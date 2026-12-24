package models

import (
	json "encoding/json"
	errors "errors"
	regexp "regexp"
	time "time"

	db "github.com/8529398670/CheckInServer/server/db"
	encryption "github.com/8529398670/CheckInServer/server/encryption"
)

// Syncing this app's records with the hosted app's (server/upstream). Both keep
// the same sealed records, each with its own versions and change numbers. For
// every record the two agreed on, an upstreamLink says which version it is
// there, and which change number here. A record whose change number is another
// one now was changed here since, so nothing has to be noted while sync is off:
// what was not sent can always be told from what is there.
//
// Neither server can read a record. When one was changed in both places, the
// link holds the other version until an unlocked browser merges the two
// (ResolveUpstream).

// Upstream is the hosted app and how far the sync with it got.
type Upstream struct {
	// Token is an API key of the hosted app, sealed on its own beyond the
	// record's own encryption. URL is the address it was given for: it is
	// never sent to another, whatever sync.address says later.
	Token string `json:"token"`
	URL   string `json:"url"`
	// Feed and Since are the hosted app's change feed, and how much of it was
	// read. Round goes up when everything is read again, which Full says is
	// under way. Moved: its change numbers went back, as after a restore.
	Feed  string `json:"feed"`
	Since int64  `json:"since"`
	Round int64  `json:"round"`
	Full  bool   `json:"full"`
	Moved bool   `json:"moved"`
	// Pushed is the change number here up to which everything was sent, or is
	// held.
	Pushed int64 `json:"pushed"`
	// Links: the hosted app passes families' private links to its website.
	Links    bool       `json:"links"`
	LastSync *time.Time `json:"last_sync,omitempty"`
	// Problem is why the last sync did not finish, a code language.yaml has
	// words for, or "".
	Problem string `json:"problem"`
}

type upstreamLink struct {
	Collection string `json:"collection"`
	ID         string `json:"id"`
	// Version and At are the hosted app's; Seq is the change number here when
	// the two agreed, and Body what they agreed on: "" for a deleted record.
	Version int64     `json:"version"`
	Deleted bool      `json:"deleted,omitempty"`
	At      time.Time `json:"at"`
	Seq     int64     `json:"seq"`
	Body    string    `json:"body,omitempty"`
	Round   int64     `json:"round"`
	// Held is the hosted app's later version of a record that was changed here
	// too.
	Held *CheckinDoc `json:"held,omitempty"`
}

// UpstreamHeld is a record changed in both places: what both started from, what
// is here, and what is there. "" is no record.
type UpstreamHeld struct {
	Collection string
	ID         string
	Base       string
	Mine       string
	Version    int64
	Theirs     string
	Remote     int64
}

var ErrUpstreamNotHeld = errors.New( "not_held" )

var upstreamKey = []byte( "upstream" )

var checkinID = regexp.MustCompile( `^[A-Za-z0-9_-]{1,128}$` )

// ValidCheckinPlace: records are only kept under these collections and ids.
func ValidCheckinPlace( collection string , id string ) ( ok bool ) {
	for _ , each := range CheckinCollections { ok = ok || each == collection }
	ok = ok && checkinID.MatchString( id )
	return
}

func upstreamIn( tx *db.Tx ) ( upstream *Upstream , err error ) {
	upstream = &Upstream{}
	if err = tx.Get( db.BucketUpstream , upstreamKey , upstream ); errors.Is( err , db.ErrNotFound ) { err = nil }
	return
}

// GetUpstream is an empty Upstream before one was set.
func GetUpstream( store *db.Store ) ( upstream *Upstream , err error ) {
	err = store.Read( func( tx *db.Tx ) ( tx_err error ) {
		upstream , tx_err = upstreamIn( tx )
		return
	} )
	return
}

// Open is the hosted app's API key itself.
func ( upstream *Upstream ) Open( store *db.Store ) ( token string , err error ) {
	return encryption.ChaChaDecryptBase64String( encryption.SubKey( store.Root() , encryption.PurposeUpstream ) , upstream.Token )
}

// SetUpstream keeps where to sync and the API key for it. How far the sync got
// stays: whether it is another app is told by its feed.
func SetUpstream( store *db.Store , url string , token string ) ( err error ) {
	sealed , err := encryption.ChaChaEncryptString( encryption.SubKey( store.Root() , encryption.PurposeUpstream ) , token )
	if err != nil { return }
	err = ChangeUpstream( store , func( upstream *Upstream ) { upstream.Token , upstream.URL , upstream.Problem = sealed , url , "" } )
	return
}

// ChangeUpstream saves what change does to the record.
func ChangeUpstream( store *db.Store , change func( upstream *Upstream ) ) ( err error ) {
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		upstream , tx_err := upstreamIn( tx )
		if tx_err != nil { return }
		change( upstream )
		return tx.Put( db.BucketUpstream , upstreamKey , upstream )
	} )
	return
}

func upstreamLinkIn( tx *db.Tx , place []byte ) ( link *upstreamLink , err error ) {
	link = &upstreamLink{}
	err = tx.Get( db.BucketUpstreamLinks , place , link )
	if err != nil { link = nil }
	if errors.Is( err , db.ErrNotFound ) { err = nil }
	return
}

func ( link *upstreamLink ) put( tx *db.Tx ) error {
	return tx.Put( db.BucketUpstreamLinks , checkinPlace( link.Collection , link.ID ) , link )
}

// live is the version a write there has to name: 0 when there is none.
func ( link *upstreamLink ) live() ( version int64 ) {
	if link != nil && link.Deleted == false { version = link.Version }
	return
}

// owed: the hosted app still has to hear of this record.
func ( link *upstreamLink ) owed( doc CheckinDoc ) ( result bool ) {
	switch {
	case link == nil: result = doc.Deleted == false
	case link.Held != nil: result = false
	case doc.Deleted: result = link.live() > 0 && link.Seq != doc.Seq
	default: result = link.Seq != doc.Seq
	}
	return
}

// StartUpstream begins reading everything from the start: the first time, and
// when the changes since the last one can no longer be told. feed is the hosted
// app's. moved: its change numbers went back, so what it lacks is not deleted
// there, but lost.
func StartUpstream( store *db.Store , feed string ) ( err error ) {
	err = ChangeUpstream( store , func( upstream *Upstream ) {
		upstream.Moved = upstream.Feed != feed
		upstream.Feed , upstream.Since , upstream.Full = feed , 0 , true
		upstream.Round++
	} )
	return
}

// TakeUpstream brings in one page of the hosted app's changes. since is its last
// change number, and more says there are others after it. changed counts the
// records this changed here.
func TakeUpstream( store *db.Store , feed string , docs []CheckinDoc , since int64 , more bool ) ( changed int , err error ) {
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		upstream , tx_err := upstreamIn( tx )
		if tx_err != nil { return }
		if upstream.Feed != feed { return ErrCheckinFeedChanged }
		state , tx_err := checkinState( tx )
		if tx_err != nil { return }
		before := state.Seq
		for _ , doc := range docs {
			if ValidCheckinPlace( doc.Collection , doc.ID ) == false { continue }
			if tx_err = takeUpstream( tx , state , upstream , doc ); tx_err != nil { return }
		}
		upstream.Since = since
		if upstream.Full && more == false {
			if tx_err = finishUpstream( tx , state , upstream ); tx_err != nil { return }
			upstream.Full , upstream.Moved = false , false
		}
		changed = int( state.Seq - before )
		if changed > 0 {
			if tx_err = tx.Put( db.BucketCheckin , checkinStateKey , state ); tx_err != nil { return }
		}
		return tx.Put( db.BucketUpstream , upstreamKey , upstream )
	} )
	return
}

func takeUpstream( tx *db.Tx , state *CheckinState , upstream *Upstream , doc CheckinDoc ) ( err error ) {
	place := checkinPlace( doc.Collection , doc.ID )
	link , err := upstreamLinkIn( tx , place )
	if err != nil { return }
	here , found , err := checkinGet( tx , place )
	if err != nil { return }
	if link == nil { link = &upstreamLink{ Collection: doc.Collection , ID: doc.ID } }
	// Asked before the link changes. A record neither app ever told the other
	// about counts as changed here, even a deleted one.
	dirty := found && link.Seq != here.Seq
	link.Round = upstream.Round
	agree := func( seq int64 ) error {
		link.Version , link.Deleted , link.At , link.Body , link.Seq , link.Held = doc.Version , doc.Deleted , doc.UpdatedAt , doc.Body , seq , nil
		return link.put( tx )
	}
	if doc.Deleted == false {
		if doc.Size , err = state.holds( doc.Collection , doc.Body ); err != nil { return }
	}
	switch {
	case upstream.Moved && link.At.After( doc.UpdatedAt ):
		// It went back to an older one: this one is sent again.
		upstream.Pushed = 0
		err = agree( 0 )
	case link.Held == nil && link.Version == doc.Version && link.Deleted == doc.Deleted && link.Body == doc.Body:
		// What was sent from here, heard back.
		err = link.put( tx )
	case found == false && doc.Deleted:
		err = agree( 0 )
	case found && here.Deleted == doc.Deleted && here.Body == doc.Body:
		err = agree( here.Seq )
	case dirty == false:
		kept := doc
		kept.UpdatedAt = time.Now().UTC().Truncate( time.Millisecond )
		if err = checkinPut( tx , state , &kept , here , found ); err != nil { return }
		err = agree( kept.Seq )
	default:
		link.Held = &doc
		err = link.put( tx )
	}
	return
}

// finishUpstream settles what the hosted app did not mention when everything
// was read again.
func finishUpstream( tx *db.Tx , state *CheckinState , upstream *Upstream ) ( err error ) {
	missing := []*upstreamLink{}
	err = tx.ForEach( db.BucketUpstreamLinks , func() any { return &upstreamLink{} } , func( _ []byte , item any ) bool {
		if link := item.( *upstreamLink ); link.Round != upstream.Round { missing = append( missing , link ) }
		return true
	} )
	if err != nil { return }
	for _ , link := range missing {
		place := checkinPlace( link.Collection , link.ID )
		here , found , get_err := checkinGet( tx , place )
		if get_err != nil { return get_err }
		live := found && here.Deleted == false
		switch {
		case upstream.Moved || live == false:
			// Lost there, so it is sent as new, or gone in both places.
			upstream.Pushed = 0
			err = tx.Delete( db.BucketUpstreamLinks , place )
		case link.Seq == here.Seq && link.Held == nil:
			// Deleted there so long ago that the delete itself is forgotten.
			gone := CheckinDoc{ Collection: link.Collection , ID: link.ID , Deleted: true , UpdatedAt: time.Now().UTC().Truncate( time.Millisecond ) }
			if err = checkinPut( tx , state , &gone , here , true ); err != nil { return }
			err = tx.Delete( db.BucketUpstreamLinks , place )
		default:
			link.Held = &CheckinDoc{ Collection: link.Collection , ID: link.ID , Deleted: true , UpdatedAt: link.At }
			link.Round = upstream.Round
			err = link.put( tx )
		}
		if err != nil { return }
	}
	return
}

// UpstreamOwed is the next records the hosted app has to hear of, after change
// number after: at most limit of them, and of about max_bytes. next is where to
// go on from, and more whether there is anything there.
func UpstreamOwed( store *db.Store , after int64 , limit int , max_bytes int ) ( ops []CheckinOp , docs []CheckinDoc , next int64 , more bool , err error ) {
	next = after
	err = store.Read( func( tx *db.Tx ) error {
		used := 0
		return tx.Range( db.BucketCheckinFeed , checkinSeqKey( after + 1 ) , func( _ []byte , open func( any ) error ) ( going bool , visit_err error ) {
			var place string
			if visit_err = open( &place ); visit_err != nil { return }
			doc , _ , visit_err := checkinGet( tx , []byte( place ) )
			if visit_err != nil { return }
			link , visit_err := upstreamLinkIn( tx , []byte( place ) )
			if visit_err != nil { return }
			if link.owed( doc ) {
				if len( docs ) == limit || ( len( docs ) > 0 && used + len( doc.Body ) > max_bytes ) { more = true; return }
				used += len( doc.Body )
				version := link.live()
				ops = append( ops , CheckinOp{ Delete: doc.Deleted , Collection: doc.Collection , ID: doc.ID , Body: doc.Body , IfVersion: &version } )
				docs = append( docs , doc )
			}
			next = doc.Seq
			return true , nil
		} )
	} )
	return
}

// UpstreamSent is one record the hosted app took: Doc as it was sent, and the
// version and time it has there.
type UpstreamSent struct {
	Doc     CheckinDoc
	Version int64
	At      time.Time
}

// SentUpstream notes what the hosted app took. A record changed here meanwhile
// has another change number by now, and is sent again.
func SentUpstream( store *db.Store , sent []UpstreamSent ) ( err error ) {
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		upstream , tx_err := upstreamIn( tx )
		if tx_err != nil { return }
		for _ , each := range sent {
			link := &upstreamLink{ Collection: each.Doc.Collection , ID: each.Doc.ID , Version: each.Version , Deleted: each.Doc.Deleted , At: each.At , Seq: each.Doc.Seq , Body: each.Doc.Body , Round: upstream.Round }
			if tx_err = link.put( tx ); tx_err != nil { return }
		}
		return
	} )
	return
}

// UpstreamStanding is how many records were not sent, and how many wait for a
// browser to merge them.
func UpstreamStanding( store *db.Store ) ( owed int , held int , err error ) {
	err = store.Read( func( tx *db.Tx ) ( tx_err error ) {
		upstream , tx_err := upstreamIn( tx )
		if tx_err != nil { return }
		tx_err = tx.Range( db.BucketCheckinFeed , checkinSeqKey( upstream.Pushed + 1 ) , func( _ []byte , open func( any ) error ) ( going bool , visit_err error ) {
			var place string
			if visit_err = open( &place ); visit_err != nil { return }
			doc , _ , visit_err := checkinGet( tx , []byte( place ) )
			if visit_err != nil { return }
			link , visit_err := upstreamLinkIn( tx , []byte( place ) )
			if link.owed( doc ) { owed++ }
			return true , visit_err
		} )
		if tx_err != nil { return }
		return tx.ForEach( db.BucketUpstreamLinks , func() any { return &struct{ Held json.RawMessage `json:"held"` }{} } , func( _ []byte , item any ) bool {
			if len( item.( *struct{ Held json.RawMessage `json:"held"` } ).Held ) > 0 { held++ }
			return true
		} )
	} )
	return
}

// ListUpstreamHeld is the records changed in both places, at most limit.
func ListUpstreamHeld( store *db.Store , limit int ) ( rows []UpstreamHeld , err error ) {
	err = store.Read( func( tx *db.Tx ) ( tx_err error ) {
		links := []*upstreamLink{}
		tx_err = tx.ForEach( db.BucketUpstreamLinks , func() any { return &upstreamLink{} } , func( _ []byte , item any ) bool {
			if link := item.( *upstreamLink ); link.Held != nil { links = append( links , link ) }
			return len( links ) < limit
		} )
		if tx_err != nil { return }
		for _ , link := range links {
			here , found , get_err := checkinGet( tx , checkinPlace( link.Collection , link.ID ) )
			if get_err != nil { return get_err }
			row := UpstreamHeld{ Collection: link.Collection , ID: link.ID , Base: link.Body , Theirs: link.Held.Body , Remote: link.Held.Version }
			if found && here.Deleted == false { row.Mine , row.Version = here.Body , here.Version }
			rows = append( rows , row )
		}
		return
	} )
	return
}

// ResolveUpstream saves what a browser made of a record changed in both places.
// remote is the version it saw there. op is the write here, with IfVersion what
// it saw here; it is sent on like any other change. A delete of what is already
// deleted here is fine.
func ResolveUpstream( store *db.Store , op CheckinOp , remote int64 ) ( result CheckinOpResult , err error ) {
	now := time.Now().UTC().Truncate( time.Millisecond )
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		place := checkinPlace( op.Collection , op.ID )
		link , tx_err := upstreamLinkIn( tx , place )
		if tx_err != nil { return }
		if link == nil || link.Held == nil || link.Held.Version != remote { return ErrUpstreamNotHeld }
		state , tx_err := checkinState( tx )
		if tx_err != nil { return }
		here , found , tx_err := checkinGet( tx , place )
		if tx_err != nil { return }
		gone := found == false || here.Deleted
		// Only a record deleted in one of the two places goes: merging is not
		// a way around who may delete.
		if op.Delete && gone == false && link.Held.Deleted == false { return ErrCheckinNotFound }
		if op.Delete && gone {
			result.Doc = here
		} else {
			if result , tx_err = checkinApply( tx , state , op , now ); tx_err != nil || result.Err != nil { return }
			if tx_err = tx.Put( db.BucketCheckin , checkinStateKey , state ); tx_err != nil { return }
		}
		held := link.Held
		link.Version , link.Deleted , link.At , link.Body , link.Seq , link.Held = held.Version , held.Deleted , held.UpdatedAt , held.Body , 0 , nil
		if tx_err = link.put( tx ); tx_err != nil { return }
		upstream , tx_err := upstreamIn( tx )
		if tx_err != nil { return }
		upstream.Pushed = min( upstream.Pushed , max( 0 , result.Doc.Seq - 1 ) )
		return tx.Put( db.BucketUpstream , upstreamKey , upstream )
	} )
	if err == nil { err = result.Err }
	return
}

// upstreamWaits: this delete has not reached the hosted app, so it must not be
// forgotten yet, however old it is.
func upstreamWaits( tx *db.Tx , doc CheckinDoc ) ( waits bool , err error ) {
	link , err := upstreamLinkIn( tx , checkinPlace( doc.Collection , doc.ID ) )
	waits = link != nil && ( link.Held != nil || link.owed( doc ) )
	return
}
