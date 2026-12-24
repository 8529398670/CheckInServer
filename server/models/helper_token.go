package models

import (
	errors "errors"
	sort "sort"
	strings "strings"
	time "time"

	db "github.com/8529398670/CheckInServer/server/db"
	encryption "github.com/8529398670/CheckInServer/server/encryption"
)

// HelperToken is the print helper's credential (cmd/helper): the one thing
// that fetches its program and the list of its hashes. It is not an API key
// and no other route believes it, so a token copied off a check-in computer
// fetches the program and nothing else: no names, no records, no metadata.
//
// There are two kinds. An install token is what an admin makes on Account
// for one install command: it works for HelperInstallTTL, and once for
// RegisterHelper. A helper token is what the installed helper gets for
// it, and keeps, to update itself; it works until an admin revokes it. It
// belongs to the computer, not to the admin who made the install token.
type HelperToken struct {
	ID         string     `json:"id"`
	Kind       string     `json:"kind"`
	// Name is the computer's name, as the helper reported it.
	Name       string     `json:"name,omitempty"`
	SecretHash string     `json:"secret_hash"`
	// CreatedBy is the admin who made the install token, carried to the
	// helper token it was exchanged for.
	CreatedBy  uint64     `json:"created_by"`
	CreatedAt  time.Time  `json:"created_at"`
	ExpiresAt  *time.Time `json:"expires_at,omitempty"`
	UsedAt     *time.Time `json:"used_at,omitempty"`
	LastUsedAt *time.Time `json:"last_used_at,omitempty"`
	RevokedAt  *time.Time `json:"revoked_at,omitempty"`
}

const (
	HelperTokenInstall = "install"
	HelperTokenHelper  = "helper"

	// HelperInstallTTL is how long an install command works.
	HelperInstallTTL = 15 * time.Minute

	// HelpersMax bounds the live helper tokens.
	HelpersMax = 200

	// helperTokenRetention is how long a dead token's row is kept, as for
	// API keys (apiKeyRetention).
	helperTokenRetention = 30 * 24 * time.Hour

	helperTokenNameMax = 80
)

var (
	ErrHelperTokenDead   = errors.New( "this print helper token does not work" )
	ErrHelperLimit = errors.New( "the app already has the maximum number of print helpers -- revoke one" )
)

// Live is whether the token works right now.
func ( token *HelperToken ) Live( now time.Time ) ( live bool ) {
	if token.RevokedAt != nil { return }
	if token.ExpiresAt != nil && now.After( *token.ExpiresAt ) { return }
	if token.Kind == HelperTokenInstall && token.UsedAt != nil { return }
	live = true
	return
}

// dead is when the token stopped working, or the zero time while it works.
func ( token *HelperToken ) dead( now time.Time ) ( at time.Time ) {
	switch {
	case token.RevokedAt != nil: at = *token.RevokedAt
	case token.Kind == HelperTokenInstall && token.UsedAt != nil: at = *token.UsedAt
	case token.ExpiresAt != nil && now.After( *token.ExpiresAt ): at = *token.ExpiresAt
	}
	return
}

func newHelperToken( kind string , created_by uint64 , name string ) ( token *HelperToken , secret string ) {
	secret = encryption.GenerateURLToken( 32 )
	token = &HelperToken{
		ID:         encryption.GenerateURLToken( 12 ),
		Kind:       kind,
		Name:       cleanHelperName( name ),
		SecretHash: encryption.Sha256Hex( secret ),
		CreatedBy:  created_by,
		CreatedAt:  time.Now().UTC(),
	}
	return
}

// cleanHelperName keeps a reported computer name short and printable.
func cleanHelperName( name string ) ( clean string ) {
	clean = strings.Map( func( character rune ) rune {
		if character < 0x20 || character == 0x7f { return -1 }
		return character
	} , strings.TrimSpace( name ) )
	if runes := []rune( clean ); len( runes ) > helperTokenNameMax { clean = string( runes[ :helperTokenNameMax ] ) }
	return
}

// MintHelperInstall makes an install token for one install command, and
// returns its credential, shown once.
func MintHelperInstall( store *db.Store , admin_id uint64 ) ( credential string , token *HelperToken , err error ) {
	token , secret := newHelperToken( HelperTokenInstall , admin_id , "" )
	expires := token.CreatedAt.Add( HelperInstallTTL )
	token.ExpiresAt = &expires
	if err = store.Put( db.BucketHelperTokens , []byte( token.ID ) , token ); err != nil { return }
	credential = joinCredential( store , token.ID , secret )
	return
}

// matchHelperToken is the token credential names, when its secret matches,
// whether or not it still works.
func matchHelperToken( tx *db.Tx , credential string ) ( token *HelperToken ) {
	id , secret , ok := splitCredential( tx.Store() , credential )
	if ok == false { return }
	found := &HelperToken{}
	if err := tx.Get( db.BucketHelperTokens , []byte( id ) , found ); err != nil { return }
	if encryption.ConstantTimeEqual( found.SecretHash , encryption.Sha256Hex( secret ) ) == false { return }
	token = found
	return
}

// LoadHelperToken is the live token credential names, or nil. It records
// use at most once per apiKeyTouchInterval, as LoadAPIKey does.
func LoadHelperToken( store *db.Store , credential string ) ( token *HelperToken ) {
	now := time.Now().UTC()
	store.Read( func( tx *db.Tx ) ( err error ) {
		if found := matchHelperToken( tx , credential ); found != nil && found.Live( now ) { token = found }
		return
	} )
	if token == nil { return }
	if token.LastUsedAt == nil || now.Sub( *token.LastUsedAt ) >= apiKeyTouchInterval {
		store.UpdateValue( db.BucketHelperTokens , []byte( token.ID ) ,
			func() any { return &HelperToken{} } ,
			func( item any ) ( mutate_err error ) {
				item.( *HelperToken ).LastUsedAt = &now
				return
			} )
		token.LastUsedAt = &now
	}
	return
}

// RegisterHelper spends an install token on a helper token for the
// computer called name, and returns the helper's credential. replaces, the
// credential of the helper this one is installed over, is revoked when it
// names a live helper token.
func RegisterHelper( store *db.Store , install_credential string , name string , replaces string ) ( credential string , helper *HelperToken , err error ) {
	now := time.Now().UTC()
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		install := matchHelperToken( tx , install_credential )
		if install == nil || install.Kind != HelperTokenInstall || install.Live( now ) == false {
			tx_err = ErrHelperTokenDead
			return
		}
		live := 0
		if tx_err = tx.ForEach( db.BucketHelperTokens , func() any { return &HelperToken{} } , func( _ []byte , item any ) bool {
			if other := item.( *HelperToken ); other.Kind == HelperTokenHelper && other.Live( now ) { live++ }
			return true
		} ); tx_err != nil { return }
		old := (*HelperToken)( nil )
		if replaces != "" {
			if found := matchHelperToken( tx , replaces ); found != nil && found.Kind == HelperTokenHelper && found.Live( now ) { old = found }
		}
		if old != nil {
			old.RevokedAt = &now
			if tx_err = tx.Put( db.BucketHelperTokens , []byte( old.ID ) , old ); tx_err != nil { return }
			live--
		}
		if live >= HelpersMax {
			tx_err = ErrHelperLimit
			return
		}
		install.UsedAt = &now
		if tx_err = tx.Put( db.BucketHelperTokens , []byte( install.ID ) , install ); tx_err != nil { return }
		made , secret := newHelperToken( HelperTokenHelper , install.CreatedBy , name )
		if tx_err = tx.Put( db.BucketHelperTokens , []byte( made.ID ) , made ); tx_err != nil { return }
		helper , credential = made , joinCredential( tx.Store() , made.ID , secret )
		return
	} )
	if err != nil { credential , helper = "" , nil }
	return
}

// ListHelpers is every helper token, newest first, revoked ones too
// until they are purged.
func ListHelpers( store *db.Store ) ( helpers []*HelperToken , err error ) {
	helpers = []*HelperToken{}
	err = store.ForEach( db.BucketHelperTokens , func() any { return &HelperToken{} } , func( _ []byte , item any ) bool {
		if token := item.( *HelperToken ); token.Kind == HelperTokenHelper { helpers = append( helpers , token ) }
		return true
	} )
	sort.SliceStable( helpers , func( i int , j int ) bool { return helpers[ i ].CreatedAt.After( helpers[ j ].CreatedAt ) } )
	return
}

// RevokeHelper ends a helper token. Revoking one already revoked
// changes nothing. db.ErrNotFound for an id that is no helper.
func RevokeHelper( store *db.Store , id string ) ( token *HelperToken , err error ) {
	now := time.Now().UTC()
	err = store.UpdateValue( db.BucketHelperTokens , []byte( id ) ,
		func() any { return &HelperToken{} } ,
		func( item any ) ( mutate_err error ) {
			found := item.( *HelperToken )
			if found.Kind != HelperTokenHelper {
				mutate_err = db.ErrNotFound
				return
			}
			if found.RevokedAt == nil { found.RevokedAt = &now }
			token = found
			return
		} )
	if err != nil { token = nil }
	return
}

// PurgeDeadHelperTokens drops tokens dead longer than helperTokenRetention,
// from the hourly purge.
func PurgeDeadHelperTokens( store *db.Store ) ( removed int , err error ) {
	now := time.Now().UTC()
	removed , err = store.DeleteWhere( db.BucketHelperTokens , func() any { return &HelperToken{} } , func( _ []byte , item any ) bool {
		at := item.( *HelperToken ).dead( now )
		return at.IsZero() == false && now.Sub( at ) > helperTokenRetention
	} )
	return
}
