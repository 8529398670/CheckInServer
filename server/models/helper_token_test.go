package models

import (
	testing "testing"
	time "time"

	db "github.com/8529398670/CheckInServer/server/db"
)

func TestAHelperInstallTokenIsSpentOnce( t *testing.T ) {
	store := testStore( t )
	install , token , err := MintHelperInstall( store , 7 )
	if err != nil { t.Fatal( err ) }
	if token.ExpiresAt == nil || token.ExpiresAt.Sub( token.CreatedAt ) != HelperInstallTTL { t.Fatalf( "expiry: %v" , token.ExpiresAt ) }
	if LoadHelperToken( store , install ) == nil { t.Fatal( "a new install token does not load" ) }
	if LoadHelperToken( store , install + "x" ) != nil { t.Fatal( "a wrong secret loads" ) }

	helper , made , err := RegisterHelper( store , install , " front\x00desk " , "" )
	if err != nil { t.Fatal( err ) }
	if made.Kind != HelperTokenHelper || made.CreatedBy != 7 || made.Name != "frontdesk" || made.ExpiresAt != nil { t.Fatalf( "%+v" , made ) }
	if LoadHelperToken( store , install ) != nil { t.Error( "a spent install token loads" ) }
	if _ , _ , err = RegisterHelper( store , install , "" , "" ); err != ErrHelperTokenDead { t.Errorf( "spent twice: %v" , err ) }
	if _ , _ , err = RegisterHelper( store , helper , "" , "" ); err != ErrHelperTokenDead { t.Errorf( "a helper token registered: %v" , err ) }

	loaded := LoadHelperToken( store , helper )
	if loaded == nil || loaded.LastUsedAt == nil { t.Fatal( "the helper token does not load, or its use is not kept" ) }
	if _ , err = RevokeHelper( store , made.ID ); err != nil { t.Fatal( err ) }
	if LoadHelperToken( store , helper ) != nil { t.Error( "a revoked helper loads" ) }
	if _ , err = RevokeHelper( store , token.ID ); err != db.ErrNotFound { t.Errorf( "revoked an install token as a helper: %v" , err ) }
}

func TestReplacingAHelperRevokesTheOld( t *testing.T ) {
	store := testStore( t )
	first_install , _ , _ := MintHelperInstall( store , 1 )
	first , _ , err := RegisterHelper( store , first_install , "a" , "" )
	if err != nil { t.Fatal( err ) }
	second_install , _ , _ := MintHelperInstall( store , 1 )
	if _ , _ , err = RegisterHelper( store , second_install , "a" , first ); err != nil { t.Fatal( err ) }
	if LoadHelperToken( store , first ) != nil { t.Error( "the replaced helper still works" ) }
	helpers , _ := ListHelpers( store )
	if len( helpers ) != 2 || helpers[ 0 ].RevokedAt != nil || helpers[ 1 ].RevokedAt == nil { t.Fatalf( "%+v" , helpers ) }
}

func TestHelpersAreCapped( t *testing.T ) {
	store := testStore( t )
	for range HelpersMax {
		token , _ := newHelperToken( HelperTokenHelper , 1 , "" )
		if err := store.Put( db.BucketHelperTokens , []byte( token.ID ) , token ); err != nil { t.Fatal( err ) }
	}
	install , _ , _ := MintHelperInstall( store , 1 )
	if _ , _ , err := RegisterHelper( store , install , "" , "" ); err != ErrHelperLimit { t.Fatalf( "past the cap: %v" , err ) }
	// The install token was not spent on a refusal.
	if LoadHelperToken( store , install ) == nil { t.Error( "a refused register spent the install token" ) }
}

func TestDeadHelperTokensArePurged( t *testing.T ) {
	store := testStore( t )
	old := time.Now().UTC().Add( -helperTokenRetention - time.Hour )
	recent := time.Now().UTC().Add( -time.Hour )
	for _ , token := range []*HelperToken{
		{ ID: "old-install" , Kind: HelperTokenInstall , ExpiresAt: &old },
		{ ID: "old-revoked" , Kind: HelperTokenHelper , RevokedAt: &old },
		{ ID: "recent-revoked" , Kind: HelperTokenHelper , RevokedAt: &recent },
		{ ID: "live" , Kind: HelperTokenHelper },
	} {
		if err := store.Put( db.BucketHelperTokens , []byte( token.ID ) , token ); err != nil { t.Fatal( err ) }
	}
	removed , err := PurgeDeadHelperTokens( store )
	if err != nil || removed != 2 { t.Fatalf( "%d %v" , removed , err ) }
}
