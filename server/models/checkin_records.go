package models

import (
	bytes "bytes"
	base64 "encoding/base64"
	binary "encoding/binary"
	json "encoding/json"
	errors "errors"
	fmt "fmt"
	strings "strings"
	time "time"

	db "github.com/8529398670/CheckInServer/server/db"
	encryption "github.com/8529398670/CheckInServer/server/encryption"
)

// The app's records, in the app's database. Every one was sealed
// in a browser: what is here is ids, sizes, times and ciphertext, and never
// the key that opens it. The format and the rules of syncing are E2EEDB's,
// whose browser client the page uses (static/js/checkin/docs_*.js).
//
// Each write and delete takes the next change number, and the feed names what
// each number was last used for. A delete leaves a tombstone for
// CheckinTombstoneAge, so a computer that was away hears about it. The feed has an
// id, which changes when the numbers go back: after a restore
// (FreshCheckinFeed), and when the key is replaced.

const (
	// CheckinRoot is the collection whose key is the encryption key. It holds no
	// records itself: the collections' keys are wrapped by it.
	CheckinRoot = "checkin"
	// CheckinMaxDocBytes is the largest one record may be, sealed.
	CheckinMaxDocBytes = 512 * 1024
	// CheckinTombstoneAge is how long a delete is remembered.
	CheckinTombstoneAge = 30 * 24 * time.Hour
	// checkinStagedAge is when a key replacement nobody finished is dropped.
	checkinStagedAge = 24 * time.Hour
	checkinLockMaxBytes = 2048

	// A sealed record: 0x02, the 16-byte id of its collection's key, a nonce
	// (24), the ciphertext with its tag (16), and a signature (64).
	checkinEnvelopeKind = 0x02
	checkinEnvelopeMin  = 1 + 16 + 24 + 16 + 64
)

// CheckinCollections is where records may be.
var CheckinCollections = []string{ "families" , "visits" , "settings" }

var (
	ErrCheckinNotSetUp      = errors.New( "checkin_not_set_up" )
	ErrCheckinExists        = errors.New( "checkin_exists" )
	ErrCheckinBadLock       = errors.New( "bad_lock" )
	ErrCheckinBadBody       = errors.New( "body must be a sealed record in base64" )
	ErrCheckinTooLarge      = errors.New( "doc_too_large" )
	ErrCheckinNotFound      = errors.New( "no such document" )
	ErrCheckinStaleKey      = errors.New( "stale_key" )
	ErrCheckinFeedChanged   = errors.New( "feed_changed" )
	ErrCheckinSyncExpired   = errors.New( "sync_expired" )
	ErrCheckinNotReplacing  = errors.New( "not_replacing" )
	errCheckinNotApplied    = errors.New( "checkin: batch not applied" )
)

// CheckinConflict is a write whose if_version no longer holds.
type CheckinConflict struct {
	Current int64
	Live    bool
}

func ( conflict *CheckinConflict ) Error() string { return "version_conflict" }

// CheckinKeys is one set of the app's keys, as the server knows them: each
// collection's lockbox, and the id of the encryption key that opens them.
type CheckinKeys struct {
	KeyID string            `json:"key_id"`
	Locks map[string]string `json:"locks"`
	At    time.Time         `json:"at"`
}

// CheckinState is the app's one record about itself.
type CheckinState struct {
	CheckinKeys
	Feed string `json:"feed"`
	Seq  int64  `json:"seq"`
	// Horizon is the newest change number a purge dropped a delete of.
	Horizon int64 `json:"horizon"`
	// Next is the keys a replacement under way is sealing with.
	Next *CheckinKeys `json:"next,omitempty"`
}

var checkinStateKey = []byte( "state" )

// CheckinDoc is one record, or its tombstone (Deleted, with no Body).
type CheckinDoc struct {
	Collection string    `json:"collection"`
	ID         string    `json:"id"`
	Version    int64     `json:"version"`
	Seq        int64     `json:"seq"`
	UpdatedAt  time.Time `json:"updated_at"`
	Size       int       `json:"size"`
	Deleted    bool      `json:"deleted,omitempty"`
	// Body is the envelope in base64, as it came and as it goes out.
	Body string `json:"body,omitempty"`
}

// CheckinOp is one write or delete. Refused is why the caller already turned
// it down: it is not tried, and answered with that.
type CheckinOp struct {
	Delete     bool
	Collection string
	ID         string
	Body       string
	IfVersion  *int64
	Refused    error
}

// CheckinOpResult is what became of a CheckinOp. Repeated: it was already done
// by an earlier send of the same request, and nothing was written.
type CheckinOpResult struct {
	Doc      CheckinDoc
	Repeated bool
	Err      error
}

type checkinStaged struct {
	Version int64  `json:"version"`
	Body    string `json:"body"`
}

func checkinPlace( collection string , id string ) []byte { return []byte( collection + "/" + id ) }

func checkinSeqKey( seq int64 ) []byte { return binary.BigEndian.AppendUint64( nil , uint64( seq ) ) }

// checkinLockbox is a lockbox's shape. The server cannot open one, but it has
// to be able to say whose key it needs and which it holds.
type checkinLockbox struct {
	Parent string `json:"parent"`
	By     string `json:"by"`
	KeyID  string `json:"key_id"`
	Epoch  uint64 `json:"epoch"`
	NonceR string `json:"nonce_r"`
	Read   string `json:"read"`
	NonceW string `json:"nonce_w"`
	Write  string `json:"write"`
	Sig    string `json:"sig"`
}

func parseCheckinLock( text string ) ( box checkinLockbox , ok bool ) {
	if len( text ) > checkinLockMaxBytes { return }
	decoder := json.NewDecoder( strings.NewReader( text ) )
	decoder.DisallowUnknownFields()
	if decoder.Decode( &box ) != nil || decoder.More() || box.Parent != CheckinRoot || box.Epoch == 0 { return }
	for _ , field := range []struct { text string; size int }{
		{ box.By , 16 } , { box.KeyID , 16 } , { box.NonceR , 24 } , { box.Read , 80 } , { box.NonceW , 24 } , { box.Write , 48 } , { box.Sig , 64 } ,
	} {
		raw , err := base64.StdEncoding.Strict().DecodeString( field.text )
		if err != nil || len( raw ) != field.size { return }
	}
	ok = true
	return
}

// newCheckinKeys checks that locks is a lockbox for each collection, all of
// them wrapped by one encryption key.
func newCheckinKeys( locks map[string]string ) ( keys CheckinKeys , err error ) {
	err = ErrCheckinBadLock
	if len( locks ) != len( CheckinCollections ) { return }
	for _ , collection := range CheckinCollections {
		box , ok := parseCheckinLock( locks[ collection ] )
		if ok == false || ( keys.KeyID != "" && box.By != keys.KeyID ) { return }
		keys.KeyID = box.By
	}
	keys.Locks , keys.At = locks , time.Now().UTC()
	err = nil
	return
}

// holds is nil when body is a record sealed with collection's key in keys.
func ( keys CheckinKeys ) holds( collection string , body string ) ( size int , err error ) {
	raw , decode_err := base64.StdEncoding.Strict().DecodeString( body )
	if decode_err != nil || len( raw ) < checkinEnvelopeMin || raw[ 0 ] != checkinEnvelopeKind {
		err = ErrCheckinBadBody
		return
	}
	if size = len( raw ); size > CheckinMaxDocBytes {
		err = ErrCheckinTooLarge
		return
	}
	box , _ := parseCheckinLock( keys.Locks[ collection ] )
	if box.KeyID != base64.StdEncoding.EncodeToString( raw[ 1:17 ] ) { err = ErrCheckinStaleKey }
	return
}

// checkinState is ErrCheckinNotSetUp while there is no checkin.
func checkinState( tx *db.Tx ) ( state *CheckinState , err error ) {
	state = &CheckinState{}
	if err = tx.Get( db.BucketCheckin , checkinStateKey , state ); errors.Is( err , db.ErrNotFound ) { err = ErrCheckinNotSetUp }
	return
}

// GetCheckinState is ErrCheckinNotSetUp while there is no checkin.
func GetCheckinState( store *db.Store ) ( state *CheckinState , err error ) {
	err = store.Read( func( tx *db.Tx ) ( tx_err error ) {
		state , tx_err = checkinState( tx )
		return
	} )
	return
}

// CreateCheckin starts the app, empty. There is only ever one:
// another would leave the records under keys nobody is given.
func CreateCheckin( store *db.Store , locks map[string]string ) ( state *CheckinState , err error ) {
	keys , err := newCheckinKeys( locks )
	if err != nil { return }
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		_ , tx_err = checkinState( tx )
		if tx_err == nil { return ErrCheckinExists }
		if errors.Is( tx_err , ErrCheckinNotSetUp ) == false { return }
		state = &CheckinState{ CheckinKeys: keys , Feed: encryption.GenerateURLToken( 16 ) }
		return tx.Put( db.BucketCheckin , checkinStateKey , state )
	} )
	return
}

// checkinGet is the record at collection/id, live or deleted.
func checkinGet( tx *db.Tx , place []byte ) ( doc CheckinDoc , found bool , err error ) {
	for _ , bucket := range []string{ db.BucketCheckinDocs , db.BucketCheckinTombs } {
		err = tx.Get( bucket , place , &doc )
		if errors.Is( err , db.ErrNotFound ) { err = nil; continue }
		found = err == nil
		return
	}
	return
}

// checkinPut writes doc at the next change number and takes the place out of
// wherever it was before.
func checkinPut( tx *db.Tx , state *CheckinState , doc *CheckinDoc , before CheckinDoc , found bool ) ( err error ) {
	place := checkinPlace( doc.Collection , doc.ID )
	state.Seq++
	doc.Seq = state.Seq
	// A record's first version is its change number, not 1: one made again
	// after its tombstone was purged then starts above every version the old
	// one had, so a stale if_version never matches it.
	doc.Version = before.Version + 1
	if found == false { doc.Version = doc.Seq }
	if found {
		if err = tx.Delete( db.BucketCheckinFeed , checkinSeqKey( before.Seq ) ); err != nil { return }
	}
	into , out_of := db.BucketCheckinDocs , db.BucketCheckinTombs
	if doc.Deleted { into , out_of = out_of , into }
	if found && before.Deleted != doc.Deleted {
		if err = tx.Delete( out_of , place ); err != nil { return }
	}
	if err = tx.Put( into , place , doc ); err != nil { return }
	err = tx.Put( db.BucketCheckinFeed , checkinSeqKey( doc.Seq ) , string( place ) )
	return
}

// checkinApply runs one op. refused is an answer to it, with nothing written;
// err is a failure of the database.
//
// An op sent again because its answer was lost is known by what it left: the
// same ciphertext, which no second sealing ever gives, or the tombstone one
// version past the one it was to delete.
func checkinApply( tx *db.Tx , state *CheckinState , op CheckinOp , now time.Time ) ( result CheckinOpResult , err error ) {
	if result.Err = op.Refused; result.Err != nil { return }
	before , found , err := checkinGet( tx , checkinPlace( op.Collection , op.ID ) )
	if err != nil { return }
	live := found && before.Deleted == false
	holds := op.IfVersion == nil || ( *op.IfVersion == 0 && live == false ) || ( *op.IfVersion > 0 && live && before.Version == *op.IfVersion )
	conflict := &CheckinConflict{ Current: before.Version , Live: live }
	if live == false { conflict.Current = 0 }
	doc := CheckinDoc{ Collection: op.Collection , ID: op.ID , UpdatedAt: now , Deleted: op.Delete }
	if op.Delete {
		switch {
		case found && before.Deleted && op.IfVersion != nil && before.Version == *op.IfVersion + 1:
			result.Doc , result.Repeated = before , true
			return
		case live == false:
			result.Err = ErrCheckinNotFound
			return
		case holds == false:
			result.Err = conflict
			return
		}
	} else {
		if live && holds == false && before.Body == op.Body {
			result.Doc , result.Repeated = before , true
			return
		}
		if doc.Size , result.Err = state.holds( op.Collection , op.Body ); result.Err != nil { return }
		if holds == false {
			result.Err = conflict
			return
		}
		doc.Body = op.Body
	}
	err = checkinPut( tx , state , &doc , before , found )
	result.Doc = doc
	return
}

// CheckinBatch runs ops in order in one transaction. A refused one changes
// nothing and does not stop the rest, unless atomic is set: then one refusal
// means none is applied, and applied is false. if_feed, when not "", is the
// feed they were made against: ErrCheckinFeedChanged when it is another now.
func CheckinBatch( store *db.Store , ops []CheckinOp , if_feed string , atomic bool ) ( results []CheckinOpResult , applied bool , err error ) {
	now := time.Now().UTC().Truncate( time.Millisecond )
	results = make( []CheckinOpResult , len( ops ) )
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		state , tx_err := checkinState( tx )
		if tx_err != nil { return }
		if if_feed != "" && if_feed != state.Feed { return ErrCheckinFeedChanged }
		refused := false
		before := state.Seq
		for index , op := range ops {
			if results[ index ] , tx_err = checkinApply( tx , state , op , now ); tx_err != nil { return }
			if results[ index ].Err != nil { refused = true }
		}
		if atomic && refused { return errCheckinNotApplied }
		if state.Seq != before { tx_err = tx.Put( db.BucketCheckin , checkinStateKey , state ) }
		return
	} )
	applied = err == nil
	if errors.Is( err , errCheckinNotApplied ) { err = nil }
	return
}

// CheckinGet is the live records at places, nil for one that is not there.
func CheckinGet( store *db.Store , places [][2]string ) ( docs []*CheckinDoc , err error ) {
	err = store.Read( func( tx *db.Tx ) ( tx_err error ) {
		if _ , tx_err = checkinState( tx ); tx_err != nil { return }
		for _ , place := range places {
			doc , found , get_err := checkinGet( tx , checkinPlace( place[ 0 ] , place[ 1 ] ) )
			if get_err != nil { return get_err }
			if found == false || doc.Deleted { docs = append( docs , nil ); continue }
			docs = append( docs , &doc )
		}
		return
	} )
	return
}

// checkinEach visits a collection's records in id order.
func checkinEach( tx *db.Tx , collection string , visit func( key []byte , open func( any ) error ) ( bool , error ) ) ( err error ) {
	prefix := checkinPlace( collection , "" )
	err = tx.Range( db.BucketCheckinDocs , prefix , func( key []byte , open func( any ) error ) ( bool , error ) {
		if bytes.HasPrefix( key , prefix ) == false { return false , nil }
		return visit( key , open )
	} )
	return
}

// CheckinList is one page of a collection, by id, and how many it holds. The
// page ends early once its bodies add up to max_bytes, but always has one.
func CheckinList( store *db.Store , collection string , offset int , limit int , max_bytes int ) ( docs []CheckinDoc , total int , err error ) {
	err = store.Read( func( tx *db.Tx ) ( tx_err error ) {
		if _ , tx_err = checkinState( tx ); tx_err != nil { return }
		used , full := 0 , false
		return checkinEach( tx , collection , func( _ []byte , open func( any ) error ) ( more bool , visit_err error ) {
			total++
			more = true
			if total <= offset || full { return }
			var doc CheckinDoc
			if visit_err = open( &doc ); visit_err != nil { return }
			if len( docs ) == limit || ( len( docs ) > 0 && used + doc.Size > max_bytes ) { full = true; return }
			used += doc.Size
			docs = append( docs , doc )
			return
		} )
	} )
	return
}

// CheckinPage is one page of the change feed.
type CheckinPage struct {
	Feed string
	Docs []CheckinDoc
	More bool
}

// CheckinChanges is what changed after since, oldest first, deletes included.
// ErrCheckinSyncExpired: deletes it never saw were purged, or it is ahead of
// this database, and has to start again from 0.
func CheckinChanges( store *db.Store , since int64 , limit int , max_bytes int ) ( page CheckinPage , err error ) {
	err = store.Read( func( tx *db.Tx ) ( tx_err error ) {
		state , tx_err := checkinState( tx )
		if tx_err != nil { return }
		page.Feed = state.Feed
		if since > 0 && ( since < state.Horizon || since > state.Seq ) { return ErrCheckinSyncExpired }
		used := 0
		return tx.Range( db.BucketCheckinFeed , checkinSeqKey( since + 1 ) , func( _ []byte , open func( any ) error ) ( more bool , visit_err error ) {
			var place string
			if visit_err = open( &place ); visit_err != nil { return }
			doc , found , visit_err := checkinGet( tx , []byte( place ) )
			if visit_err != nil { return }
			if found == false { return false , fmt.Errorf( "checkin: the feed names %q, which is not there" , place ) }
			if len( page.Docs ) == limit || ( len( page.Docs ) > 0 && used + doc.Size > max_bytes ) { page.More = true; return }
			used += doc.Size
			page.Docs = append( page.Docs , doc )
			return true , nil
		} )
	} )
	return
}

// CheckinCount is how many records a collection holds, and their sealed bytes.
type CheckinCount struct {
	Docs  int
	Bytes int64
}

// CheckinCounts is the CheckinCount of each collection.
func CheckinCounts( store *db.Store ) ( counts map[string]CheckinCount , err error ) {
	counts = map[string]CheckinCount{}
	err = store.Read( func( tx *db.Tx ) ( tx_err error ) {
		for _ , collection := range CheckinCollections {
			count := CheckinCount{}
			tx_err = checkinEach( tx , collection , func( _ []byte , open func( any ) error ) ( bool , error ) {
				size := struct{ Size int `json:"size"` }{}
				if open_err := open( &size ); open_err != nil { return false , open_err }
				count.Docs++
				count.Bytes += int64( size.Size )
				return true , nil
			} )
			if tx_err != nil { return }
			counts[ collection ] = count
		}
		return
	} )
	return
}

// PurgeCheckin drops deletes older than CheckinTombstoneAge, and a key
// replacement nobody finished. A computer that last synced before a dropped
// delete starts again from 0.
func PurgeCheckin( store *db.Store , now time.Time ) ( removed int , err error ) {
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		state , tx_err := checkinState( tx )
		if errors.Is( tx_err , ErrCheckinNotSetUp ) { return nil }
		if tx_err != nil { return }
		changed := false
		gone := []int64{}
		var link_err error
		removed , tx_err = tx.DeleteWhere( db.BucketCheckinTombs , func() any { return &CheckinDoc{} } , func( _ []byte , item any ) ( old bool ) {
			doc := item.( *CheckinDoc )
			if now.Sub( doc.UpdatedAt ) <= CheckinTombstoneAge || link_err != nil { return }
			waits , wait_err := upstreamWaits( tx , *doc )
			if link_err = wait_err; waits || wait_err != nil { return }
			old = true
			gone = append( gone , doc.Seq )
			return
		} )
		if tx_err = errors.Join( tx_err , link_err ); tx_err != nil { return }
		for _ , seq := range gone {
			if tx_err = tx.Delete( db.BucketCheckinFeed , checkinSeqKey( seq ) ); tx_err != nil { return }
			state.Horizon = max( state.Horizon , seq )
			changed = true
		}
		if state.Next != nil && now.Sub( state.Next.At ) > checkinStagedAge {
			state.Next = nil
			if tx_err = tx.Clear( db.BucketCheckinStaged ); tx_err != nil { return }
			changed = true
		}
		if changed { tx_err = tx.Put( db.BucketCheckin , checkinStateKey , state ) }
		return
	} )
	return
}

// FreshCheckinFeed gives the app a new feed id. A restored database needs
// it: its change numbers and versions went back, and will be handed out again
// for other writes, so every computer has to start again from 0.
func FreshCheckinFeed( store *db.Store ) ( err error ) {
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		state , tx_err := checkinState( tx )
		if errors.Is( tx_err , ErrCheckinNotSetUp ) { return nil }
		if tx_err != nil { return }
		state.Feed = encryption.GenerateURLToken( 16 )
		return tx.Put( db.BucketCheckin , checkinStateKey , state )
	} )
	return
}

// Replacing the encryption key, for a lost computer. A browser holding the old key
// seals every record again with a new one and sends them here, where they wait
// beside the live ones (StageCheckin). Work goes on meanwhile. The last step
// (CommitCheckinKeys) puts them all in place at once, and only if each was made
// from the record as it is now. From then on nothing sealed with the old key
// is here, or taken.

// StartCheckinKeys begins a replacement, dropping any that was under way.
func StartCheckinKeys( store *db.Store , locks map[string]string ) ( key_id string , err error ) {
	keys , err := newCheckinKeys( locks )
	if err != nil { return }
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		state , tx_err := checkinState( tx )
		if tx_err != nil { return }
		if keys.KeyID == state.KeyID { return ErrCheckinBadLock }
		state.Next = &keys
		if tx_err = tx.Clear( db.BucketCheckinStaged ); tx_err != nil { return }
		return tx.Put( db.BucketCheckin , checkinStateKey , state )
	} )
	key_id = keys.KeyID
	return
}

// checkinReplacing is the state, when key_id is the replacement under way.
func checkinReplacing( tx *db.Tx , key_id string ) ( state *CheckinState , err error ) {
	state , err = checkinState( tx )
	if err == nil && ( state.Next == nil || state.Next.KeyID != key_id ) { err = ErrCheckinNotReplacing }
	return
}

// StageCheckin keeps records sealed with the new keys. Each op's IfVersion is
// the version of the live record it was made from.
func StageCheckin( store *db.Store , key_id string , ops []CheckinOp ) ( err error ) {
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		state , tx_err := checkinReplacing( tx , key_id )
		if tx_err != nil { return }
		for _ , op := range ops {
			if _ , tx_err = state.Next.holds( op.Collection , op.Body ); tx_err != nil { return }
			if tx_err = tx.Put( db.BucketCheckinStaged , checkinPlace( op.Collection , op.ID ) , &checkinStaged{ Version: *op.IfVersion , Body: op.Body } ); tx_err != nil { return }
		}
		return
	} )
	return
}

// checkinMissingMax is the most records CommitCheckinKeys names at once.
const checkinMissingMax = 100

// CommitCheckinKeys finishes a replacement. missing is records that were not
// staged, or were written since: then nothing changed, and they are to be
// staged before trying again.
func CommitCheckinKeys( store *db.Store , key_id string ) ( missing [][2]string , err error ) {
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		state , tx_err := checkinReplacing( tx , key_id )
		if tx_err != nil { return }
		ready := []CheckinDoc{}
		for _ , collection := range CheckinCollections {
			tx_err = checkinEach( tx , collection , func( key []byte , open func( any ) error ) ( bool , error ) {
				var doc CheckinDoc
				var staged checkinStaged
				if open_err := open( &doc ); open_err != nil { return false , open_err }
				get_err := tx.Get( db.BucketCheckinStaged , key , &staged )
				if get_err != nil && errors.Is( get_err , db.ErrNotFound ) == false { return false , get_err }
				if get_err != nil || staged.Version != doc.Version {
					missing = append( missing , [2]string{ doc.Collection , doc.ID } )
					return len( missing ) < checkinMissingMax , nil
				}
				var size_err error
				doc.Body = staged.Body
				doc.Size , size_err = state.Next.holds( doc.Collection , doc.Body )
				ready = append( ready , doc )
				return true , size_err
			} )
			if tx_err != nil { return }
		}
		if len( missing ) > 0 { return }
		for index := range ready {
			if tx_err = tx.Put( db.BucketCheckinDocs , checkinPlace( ready[ index ].Collection , ready[ index ].ID ) , &ready[ index ] ); tx_err != nil { return }
		}
		state.CheckinKeys , state.Next = *state.Next , nil
		state.Feed = encryption.GenerateURLToken( 16 )
		if tx_err = tx.Clear( db.BucketCheckinStaged ); tx_err != nil { return }
		return tx.Put( db.BucketCheckin , checkinStateKey , state )
	} )
	return
}
