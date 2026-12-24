package routes

import (
	bytes "bytes"
	fmt "fmt"
	io "io"
	http "net/http"
	httptest "net/http/httptest"
	sort "sort"
	strings "strings"
	testing "testing"
	time "time"

	fiber "github.com/gofiber/fiber/v3"

	db "github.com/8529398670/CheckInServer/server/db"
	models "github.com/8529398670/CheckInServer/server/models"
	upstream "github.com/8529398670/CheckInServer/server/upstream"
)

// syncPair is this computer's app and the hosted one, which it reaches over
// real HTTP. on hears each request before the hosted app does: it may answer
// instead (true), and lose drops the hosted app's answer after it acted.
type syncPair struct {
	here     *authFixture
	hosted   *authFixture
	checkin  *testCheckin
	desk     *browser
	there    *browser
	server   *httptest.Server
	syncer   *upstream.Syncer
	requests int
	on       func( request *http.Request ) bool
	lose     func( request *http.Request ) bool
}

func newSyncPair( t *testing.T ) ( pair *syncPair ) {
	t.Helper()
	pair = &syncPair{ here: newAuthFixture( t ) , hosted: newAuthFixture( t ) , checkin: newTestCheckin() }
	pair.server = httptest.NewServer( http.HandlerFunc( func( writer http.ResponseWriter , request *http.Request ) {
		pair.requests++
		if pair.on != nil && pair.on( request ) { panic( http.ErrAbortHandler ) }
		raw , _ := io.ReadAll( request.Body )
		passed , _ := http.NewRequest( request.Method , request.URL.RequestURI() , bytes.NewReader( raw ) )
		passed.Header = request.Header.Clone()
		response , err := pair.hosted.app.Test( passed , fiber.TestConfig{ Timeout: 20 * time.Second } )
		if err != nil || ( pair.lose != nil && pair.lose( request ) ) { panic( http.ErrAbortHandler ) }
		writer.WriteHeader( response.StatusCode )
		io.Copy( writer , response.Body )
	} ) )
	pair.server.Config.ErrorLog = nil
	t.Cleanup( pair.server.Close )
	pair.desk , pair.there = pair.here.signIn( t , pair.here.owner.ID ) , pair.hosted.signIn( t , pair.hosted.owner.ID )
	pair.syncer = upstream.New( pair.here.store , pair.here.handlers.Settings )
	pair.here.handlers.Upstream = pair.syncer
	pair.connect( t )
	return
}

func ( pair *syncPair ) connect( t *testing.T ) {
	t.Helper()
	credential , _ , err := models.IssueAPIKey( pair.hosted.store , pair.hosted.owner.ID , "sync" , models.RoleAdmin , 0 )
	if err != nil { t.Fatal( err ) }
	if err = models.SetUpstream( pair.here.store , pair.server.URL , credential ); err != nil { t.Fatal( err ) }
	pair.here.cfg.Sync.Address = pair.server.URL
}

func ( pair *syncPair ) setUp( t *testing.T , fixture *authFixture ) {
	t.Helper()
	if _ , err := models.CreateCheckin( fixture.store , pair.checkin.locks ); err != nil { t.Fatal( err ) }
}

// sync switches syncing on, runs it once, and says what problem it had.
func ( pair *syncPair ) sync( t *testing.T ) ( problem string ) {
	t.Helper()
	pair.here.cfg.Sync.Enabled = true
	if _ , err := pair.syncer.Run(); err != nil { t.Fatal( err ) }
	saved , err := models.GetUpstream( pair.here.store )
	if err != nil { t.Fatal( err ) }
	return saved.Problem
}

func ( pair *syncPair ) save( t *testing.T , client *browser , ops ...fiber.Map ) {
	t.Helper()
	if status , reply := batch( t , client , ops... ); status != 200 || strings.Trim( statuses( reply ) , "20 " ) != "" { t.Fatalf( "saving: %d %v" , status , reply ) }
}

// records is what an app holds: each live record as place=body.
func records( t *testing.T , store *db.Store ) ( list string ) {
	t.Helper()
	rows := []string{}
	for _ , collection := range models.CheckinCollections {
		docs , _ , err := models.CheckinList( store , collection , 0 , 10000 , 1 << 30 )
		if err != nil { t.Fatal( err ) }
		for _ , doc := range docs { rows = append( rows , doc.Collection + "/" + doc.ID + "=" + doc.Body ) }
	}
	sort.Strings( rows )
	return strings.Join( rows , "\n" )
}

func versionAt( t *testing.T , store *db.Store , collection string , id string ) ( version int ) {
	t.Helper()
	docs , err := models.CheckinGet( store , [][2]string{ { collection , id } } )
	if err != nil { t.Fatal( err ) }
	if docs[ 0 ] != nil { version = int( docs[ 0 ].Version ) }
	return
}

// same checks that both hold the same count records, and nothing is left over.
func ( pair *syncPair ) same( t *testing.T , when string , count int ) {
	t.Helper()
	here , there := records( t , pair.here.store ) , records( t , pair.hosted.store )
	if here != there { t.Fatalf( "%s: here\n%.2000s\nthere\n%.2000s" , when , here , there ) }
	if got := len( strings.Fields( here ) ); got != count { t.Fatalf( "%s: %d records, not %d" , when , got , count ) }
	if owed , held , err := models.UpstreamStanding( pair.here.store ); err != nil || owed != 0 || held != 0 { t.Fatalf( "%s: %d unsent, %d held, %v" , when , owed , held , err ) }
}

// TestSyncOfflineMode: nothing is contacted, and what was done meanwhile,
// deletes included, goes along when sync is switched on.
func TestSyncOfflineMode( t *testing.T ) {
	t.Parallel()
	pair := newSyncPair( t )
	pair.setUp( t , pair.here )
	// On with no address, as a new install is: silence, and no problem.
	address := pair.here.cfg.Sync.Address
	pair.here.cfg.Sync.Enabled , pair.here.cfg.Sync.Address = true , ""
	pair.syncer.Run()
	if _ , fresh := pair.desk.do( t , http.MethodGet , "/api/checkin/sync" , nil ); pair.requests != 0 || fresh[ "mode" ] != "on" || fresh[ "has_key" ] != false || fresh[ "problem" ] != "" { t.Errorf( "not connected yet: %d requests, %v" , pair.requests , fresh ) }
	pair.here.cfg.Sync.Enabled , pair.here.cfg.Sync.Address = false , address
	pair.save( t , pair.desk , pair.checkin.set( "families" , "a" , 0 ) , pair.checkin.set( "families" , "b" , 0 ) , pair.checkin.set( "visits" , "v" , 0 ) , pair.checkin.set( "settings" , "s" , 0 ) )
	pair.save( t , pair.desk , remove( "families" , "b" , nil ) )
	pair.save( t , pair.desk , pair.checkin.set( "families" , "a" , versionAt( t , pair.here.store , "families" , "a" ) ) )
	pair.syncer.Run()
	pair.syncer.Changed()
	if pair.requests != 0 { t.Fatalf( "offline mode made %d requests" , pair.requests ) }
	status , reply := pair.desk.do( t , http.MethodGet , "/api/checkin/sync" , nil )
	if status != 200 || reply[ "mode" ] != "offline" || reply[ "unsent" ] != float64( 3 ) || reply[ "problem" ] != "" { t.Errorf( "offline: %d %v" , status , reply ) }

	// The hosted app is empty: it takes this computer's keys.
	if problem := pair.sync( t ); problem != "" { t.Fatal( problem ) }
	pair.same( t , "caught up" , 3 )
	if _ , reply = pair.desk.do( t , http.MethodGet , "/api/checkin/sync" , nil ); reply[ "mode" ] != "on" || reply[ "last_sync" ] == nil { t.Errorf( "on: %v" , reply ) }

	// Both ways, once each: nothing is sent back and forth.
	pair.save( t , pair.there , pair.checkin.set( "families" , "c" , 0 ) , remove( "visits" , "v" , nil ) )
	pair.save( t , pair.desk , pair.checkin.set( "families" , "d" , 0 ) )
	pair.sync( t )
	pair.same( t , "both ways" , 4 )
	before , _ := models.GetCheckinState( pair.hosted.store )
	pair.sync( t )
	after , _ := models.GetCheckinState( pair.hosted.store )
	if before.Seq != after.Seq { t.Error( "a sync with nothing new wrote something" ) }

	// Off again: silence, and the next time catches up.
	pair.here.cfg.Sync.Enabled = false
	asked := pair.requests
	pair.save( t , pair.desk , pair.checkin.set( "families" , "e" , 0 ) , remove( "families" , "d" , nil ) )
	pair.syncer.Run()
	if pair.requests != asked { t.Error( "switched off, it still contacted the hosted app" ) }
	pair.sync( t )
	pair.same( t , "on again" , 4 )
}

// TestSyncInterrupted: the connection fails at every request in turn, before
// and after the hosted app acted, and everything still arrives once.
func TestSyncInterrupted( t *testing.T ) {
	t.Parallel()
	pair := newSyncPair( t )
	pair.setUp( t , pair.here )
	for group := 0; group < 3; group++ {
		ops := []fiber.Map{}
		for index := 0; index < 90; index++ { ops = append( ops , pair.checkin.set( "families" , fmt.Sprintf( "f%d-%d" , group , index ) , 0 ) ) }
		pair.save( t , pair.desk , ops... )
	}
	failures := 0
	for lost := 0; lost < 2; lost++ {
		for at := 1; at <= 6; at++ {
			count := 0
			// Two in a row: Go's client quietly sends a GET again when a kept
			// connection drops.
			fail := func( *http.Request ) bool { count++; return count == at || count == at + 1 }
			pair.on , pair.lose = nil , nil
			if lost == 1 { pair.lose = fail } else { pair.on = fail }
			if pair.sync( t ) == "sync_unreachable" { failures++ }
			pair.save( t , pair.desk , pair.checkin.set( "visits" , fmt.Sprintf( "v%d-%d" , lost , at ) , 0 ) )
		}
	}
	if failures < 8 { t.Errorf( "only %d syncs were cut short" , failures ) }
	pair.on , pair.lose = nil , nil
	if problem := pair.sync( t ); problem != "" { t.Fatal( problem ) }
	pair.same( t , "after the interruptions" , 282 )
	for index := 0; index < 90; index++ {
		// A record sent twice would have a later version.
		id := fmt.Sprintf( "f1-%d" , index )
		doc , _ := models.CheckinGet( pair.hosted.store , [][2]string{ { "families" , id } } )
		if doc[ 0 ].Version != doc[ 0 ].Seq { t.Fatalf( "%s was written twice" , id ) }
	}
}

// TestSyncHeld: a record changed in both places waits for a browser, the rest
// goes on, and what the browser made of it reaches both.
func TestSyncHeld( t *testing.T ) {
	t.Parallel()
	pair := newSyncPair( t )
	pair.setUp( t , pair.here )
	pair.save( t , pair.desk , pair.checkin.set( "families" , "both" , 0 ) , pair.checkin.set( "families" , "gone" , 0 ) , pair.checkin.set( "families" , "edited" , 0 ) )
	pair.sync( t )
	base := strings.Split( records( t , pair.here.store ) , "\n" )[ 0 ]

	edit := func( fixture *authFixture , client *browser , id string ) { pair.save( t , client , pair.checkin.set( "families" , id , versionAt( t , fixture.store , "families" , id ) ) ) }
	edit( pair.here , pair.desk , "both" )
	edit( pair.hosted , pair.there , "both" )
	pair.save( t , pair.desk , remove( "families" , "gone" , nil ) )
	edit( pair.hosted , pair.there , "gone" )
	edit( pair.here , pair.desk , "edited" )
	pair.save( t , pair.there , remove( "families" , "edited" , nil ) )
	pair.save( t , pair.desk , pair.checkin.set( "families" , "other" , 0 ) )
	if problem := pair.sync( t ); problem != "" { t.Fatal( problem ) }
	if versionAt( t , pair.hosted.store , "families" , "other" ) == 0 { t.Error( "held records kept the rest back" ) }

	held := func() ( rows map[string]map[string]any ) {
		rows = map[string]map[string]any{}
		_ , reply := pair.desk.do( t , http.MethodGet , "/api/checkin/held" , nil )
		list , _ := reply[ "held" ].( []any )
		for _ , each := range list { row := each.( map[string]any ); rows[ row[ "id" ].( string ) ] = row }
		return
	}
	rows := held()
	if len( rows ) != 3 { t.Fatalf( "held: %v" , rows ) }
	if both := rows[ "both" ]; "families/both=" + both[ "base" ].( string ) != base || both[ "mine" ] == "" || both[ "theirs" ] == "" || both[ "mine" ] == both[ "theirs" ] { t.Errorf( "both: %v" , both ) }
	if rows[ "gone" ][ "mine" ] != "" || rows[ "edited" ][ "theirs" ] != "" { t.Errorf( "deletes: %v" , rows ) }

	resolve := func( id string , body string ) ( status int , code any ) {
		row := rows[ id ]
		status , reply := send( t , pair.desk , "/api/checkin/held" , fiber.Map{ "collection": "families" , "id": id , "body": body , "version": row[ "version" ] , "theirs_version": row[ "theirs_version" ] } )
		return status , reply[ "error" ]
	}
	if status , code := resolve( "both" , "" ); status != 404 { t.Errorf( "deleted by a merge: %d %v" , status , code ) }
	merged := pair.checkin.seal( "families" , 50 )
	if status , code := resolve( "both" , merged ); status != 200 { t.Fatalf( "resolving: %d %v" , status , code ) }
	if status , code := resolve( "both" , merged ); status != 409 || code != "not_held" { t.Errorf( "resolving twice: %d %v" , status , code ) }
	// Kept as deleted, and kept as edited.
	if status , code := resolve( "gone" , "" ); status != 200 { t.Fatalf( "resolving a delete: %d %v" , status , code ) }
	if status , code := resolve( "edited" , pair.checkin.seal( "families" , 60 ) ); status != 200 { t.Fatalf( "resolving an edit: %d %v" , status , code ) }
	pair.sync( t )
	pair.same( t , "resolved" , 3 )
	if strings.Contains( records( t , pair.hosted.store ) , merged ) == false { t.Error( "the merged record did not arrive" ) }

	// Edited here again while held, and there again too: still one merge.
	edit( pair.here , pair.desk , "both" )
	edit( pair.hosted , pair.there , "both" )
	pair.sync( t )
	edit( pair.here , pair.desk , "both" )
	edit( pair.hosted , pair.there , "both" )
	pair.sync( t )
	if rows = held(); len( rows ) != 1 { t.Fatalf( "held again: %v" , rows ) }
	resolve( "both" , pair.checkin.seal( "families" , 70 ) )
	pair.sync( t )
	pair.same( t , "resolved again" , 3 )

	// A setting changed in both places waits for an admin.
	setting := func( fixture *authFixture , client *browser ) { pair.save( t , client , pair.checkin.set( "settings" , "pickup" , versionAt( t , fixture.store , "settings" , "pickup" ) ) ) }
	setting( pair.here , pair.desk )
	pair.sync( t )
	setting( pair.here , pair.desk )
	setting( pair.hosted , pair.there )
	pair.sync( t )
	user := pair.here.signIn( t , pair.here.alice.ID )
	if _ , reply := user.do( t , http.MethodGet , "/api/checkin/held" , nil ); len( reply[ "held" ].( []any ) ) != 0 { t.Errorf( "held for a user: %v" , reply ) }
	row := held()[ "pickup" ]
	if row == nil { t.Fatal( "an admin was not given the setting" ) }
	merge := fiber.Map{ "collection": "settings" , "id": "pickup" , "body": pair.checkin.seal( "settings" , 5 ) , "version": row[ "version" ] , "theirs_version": row[ "theirs_version" ] }
	if status , reply := send( t , user , "/api/checkin/held" , merge ); status != 403 || reply[ "error" ] != "admin_only" { t.Errorf( "a user merged a setting: %d %v" , status , reply ) }
	if status , reply := send( t , pair.desk , "/api/checkin/held" , merge ); status != 200 { t.Errorf( "an admin merged a setting: %d %v" , status , reply ) }
}

// TestSyncKeys: a hosted app with another key is refused and hears nothing, and
// a new computer takes the hosted app's.
func TestSyncKeys( t *testing.T ) {
	t.Parallel()
	pair := newSyncPair( t )
	pair.setUp( t , pair.here )
	other := newTestCheckin()
	if _ , err := models.CreateCheckin( pair.hosted.store , other.locks ); err != nil { t.Fatal( err ) }
	pair.save( t , pair.desk , pair.checkin.set( "families" , "a" , 0 ) )
	writes := 0
	pair.on = func( request *http.Request ) bool { if request.Method != http.MethodGet { writes++ }; return false }
	if problem := pair.sync( t ); problem != "sync_other_key" { t.Errorf( "another key: %q" , problem ) }
	if writes != 0 || records( t , pair.hosted.store ) != "" { t.Error( "something was sent to an app with another key" ) }

	fresh := newSyncPair( t )
	if problem := fresh.sync( t ); problem != "" { t.Errorf( "neither set up: %q" , problem ) }
	fresh.setUp( t , fresh.hosted )
	fresh.save( t , fresh.there , fresh.checkin.set( "families" , "a" , 0 ) , fresh.checkin.set( "visits" , "v" , 0 ) )
	if problem := fresh.sync( t ); problem != "" { t.Fatal( problem ) }
	fresh.same( t , "a new computer" , 2 )

	// Access keys: revoked, and one that is no admin's.
	keys , _ := models.ListAPIKeys( fresh.hosted.store )
	for _ , key := range keys { models.RevokeAPIKey( fresh.hosted.store , key.ID ) }
	if problem := fresh.sync( t ); problem != "sync_key_refused" { t.Errorf( "a revoked key: %q" , problem ) }
	credential , _ , _ := models.IssueAPIKey( fresh.hosted.store , fresh.hosted.alice.ID , "user" , models.RoleUser , 0 )
	models.SetUpstream( fresh.here.store , fresh.server.URL , credential )
	if problem := fresh.sync( t ); problem != "sync_key_not_admin" { t.Errorf( "a user's key: %q" , problem ) }
}

// TestSyncAfterRestore: a hosted app that went back in time is given again what
// it lost, and a delete that waited longer than deletes are kept still arrives.
func TestSyncAfterRestore( t *testing.T ) {
	t.Parallel()
	pair := newSyncPair( t )
	pair.setUp( t , pair.here )
	pair.save( t , pair.desk , pair.checkin.set( "families" , "a" , 0 ) , pair.checkin.set( "families" , "b" , 0 ) , pair.checkin.set( "families" , "c" , 0 ) )
	pair.sync( t )

	// Deleted here in offline mode, for longer than a tombstone lasts.
	pair.here.cfg.Sync.Enabled = false
	pair.save( t , pair.desk , remove( "families" , "a" , nil ) )
	later := time.Now().Add( models.CheckinTombstoneAge + time.Hour )
	if removed , err := models.PurgeCheckin( pair.here.store , later ); err != nil || removed != 0 { t.Errorf( "an unsent delete was forgotten: %d %v" , removed , err ) }
	pair.sync( t )
	pair.same( t , "a late delete" , 2 )
	if removed , err := models.PurgeCheckin( pair.here.store , later ); err != nil || removed != 1 { t.Errorf( "a sent delete was kept: %d %v" , removed , err ) }

	// Deleted there, and forgotten there too before this computer heard.
	pair.save( t , pair.there , remove( "families" , "b" , nil ) , pair.checkin.set( "visits" , "v" , 0 ) )
	if _ , err := models.PurgeCheckin( pair.hosted.store , later ); err != nil { t.Fatal( err ) }
	if problem := pair.sync( t ); problem != "" { t.Fatal( problem ) }
	pair.same( t , "a forgotten delete" , 2 )

	// Another feed, with nothing in it but the keys: all of it is sent again.
	replaced := newAuthFixture( t )
	pair.hosted = replaced
	pair.setUp( t , replaced )
	pair.there = replaced.signIn( t , replaced.owner.ID )
	pair.connect( t )
	if problem := pair.sync( t ); problem != "" { t.Fatal( problem ) }
	pair.same( t , "a restored server" , 2 )
}

// TestSyncSettings: only an admin switches it, an address has to be safe for
// the key, and the key is in no answer.
func TestSyncSettings( t *testing.T ) {
	t.Parallel()
	fixture , _ := checkinFixture( t )
	user := fixture.signIn( t , fixture.alice.ID )
	if status , _ := send( t , user , "/api/admin/checkin/sync" , fiber.Map{ "enabled": false } ); status != 403 { t.Errorf( "a user switched it: %d" , status ) }
	owner := fixture.signIn( t , fixture.owner.ID )
	for address , code := range map[string]string{ "nonsense": "sync_address_invalid" , "https://a.example.com/path": "sync_address_invalid" , "http://a.example.com": "sync_address_not_https" , "https://a.example.com": "sync_no_key" } {
		if status , reply := send( t , owner , "/api/admin/checkin/sync" , fiber.Map{ "enabled": true , "address": address } ); status != 400 || reply[ "error" ] != code { t.Errorf( "%s: %d %v" , address , status , reply ) }
	}
	models.SetUpstream( fixture.store , "https://a.example.com" , "the-secret" )
	fixture.cfg.Sync.Address = "https://a.example.com"
	_ , text := checkinGet( t , owner , "/api/checkin/sync" , nil )
	if strings.Contains( text , "the-secret" ) || strings.Contains( text , `"has_key":true` ) == false || strings.Contains( text , "a.example.com" ) == false { t.Errorf( "an admin sees: %s" , text ) }
	if _ , text = checkinGet( t , user , "/api/checkin/sync" , nil ); strings.Contains( text , "a.example.com" ) { t.Errorf( "a user sees: %s" , text ) }
}
