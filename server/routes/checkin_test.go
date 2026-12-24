package routes

import (
	bytes "bytes"
	rand "crypto/rand"
	base64 "encoding/base64"
	json "encoding/json"
	fmt "fmt"
	http "net/http"
	strings "strings"
	testing "testing"
	time "time"

	fiber "github.com/gofiber/fiber/v3"

	db "github.com/8529398670/CheckInServer/server/db"
	models "github.com/8529398670/CheckInServer/server/models"
)

// testCheckin stands in for a browser: lockboxes and sealed records of the
// right shape, with random bytes where the ciphertext goes.
type testCheckin struct {
	locks map[string]string
	ids   map[string][]byte
}

func randomBytes( size int ) ( raw []byte ) {
	raw = make( []byte , size )
	rand.Read( raw )
	return
}

func newTestCheckin() ( checkin *testCheckin ) {
	checkin = &testCheckin{ locks: map[string]string{} , ids: map[string][]byte{} }
	root := randomBytes( 16 )
	for _ , collection := range models.CheckinCollections {
		checkin.ids[ collection ] = randomBytes( 16 )
		box , _ := json.Marshal( map[string]any{
			"parent": "checkin" , "by": root , "key_id": checkin.ids[ collection ] , "epoch": 1 ,
			"nonce_r": randomBytes( 24 ) , "read": randomBytes( 80 ) , "nonce_w": randomBytes( 24 ) , "write": randomBytes( 48 ) , "sig": randomBytes( 64 ) ,
		} )
		checkin.locks[ collection ] = string( box )
	}
	return
}

func ( checkin *testCheckin ) seal( collection string , size int ) ( body string ) {
	raw := append( []byte{ 0x02 } , checkin.ids[ collection ]... )
	return base64.StdEncoding.EncodeToString( append( raw , randomBytes( 24 + 16 + 64 + size )... ) )
}

func checkinFixture( t *testing.T ) ( fixture *authFixture , checkin *testCheckin ) {
	t.Helper()
	fixture , checkin = newAuthFixture( t ) , newTestCheckin()
	if _ , err := models.CreateCheckin( fixture.store , checkin.locks ); err != nil { t.Fatal( err ) }
	return
}

func ( checkin *testCheckin ) set( collection string , id string , version int ) ( result fiber.Map ) {
	return fiber.Map{ "op": "set" , "collection": collection , "id": id , "if_version": version , "body": checkin.seal( collection , 40 ) }
}

func remove( collection string , id string , version any ) ( result fiber.Map ) {
	result = fiber.Map{ "op": "delete" , "collection": collection , "id": id }
	if version != nil { result[ "if_version" ] = version }
	return
}

func batch( t *testing.T , client *browser , ops ...fiber.Map ) ( status int , reply map[string]any ) {
	t.Helper()
	return send( t , client , "/api/checkin/docs/batch" , fiber.Map{ "ops": ops } )
}

func result( reply map[string]any , index int ) ( row map[string]any ) {
	rows , _ := reply[ "results" ].( []any )
	if index < len( rows ) { row , _ = rows[ index ].( map[string]any ) }
	return
}

func versionOf( reply map[string]any , index int ) ( version int ) {
	doc , _ := result( reply , index )[ "doc" ].( map[string]any )
	number , _ := doc[ "version" ].( float64 )
	return int( number )
}

func statuses( reply map[string]any ) ( list string ) {
	rows , _ := reply[ "results" ].( []any )
	for index := range rows { list += fmt.Sprint( " " , result( reply , index )[ "status" ] ) }
	return strings.TrimSpace( list )
}

// feedPage is the ids in one page of the feed, a delete marked with a dash.
func feedPage( t *testing.T , client *browser , since int , more string ) ( status int , ids string , reply map[string]any ) {
	t.Helper()
	status , reply = client.do( t , http.MethodGet , fmt.Sprintf( "/api/checkin/changes?since=%d%s" , since , more ) , nil )
	rows , _ := reply[ "changes" ].( []any )
	for _ , each := range rows {
		row := each.( map[string]any )
		if row[ "deleted" ] == true { ids += "-" }
		ids += row[ "id" ].( string ) + " "
	}
	ids = strings.TrimSpace( ids )
	return
}

func checkinGet( t *testing.T , client *browser , path string , headers map[string]string ) ( status int , text string ) {
	t.Helper()
	request , _ := http.NewRequest( http.MethodGet , path , nil )
	request.Header.Set( "Cookie" , client.cookie )
	for name , value := range headers { request.Header.Set( name , value ) }
	response , err := client.fixture.app.Test( request )
	if err != nil { t.Fatal( err ) }
	raw := new( bytes.Buffer )
	raw.ReadFrom( response.Body )
	return response.StatusCode , raw.String()
}

// TestCheckinRoles: a viewer reads, a user also writes, only an admin deletes
// anything or changes a setting, and one refused op leaves the rest of a queue moving.
func TestCheckinRoles( t *testing.T ) {
	fixture , checkin := checkinFixture( t )
	viewer_account , _ := models.CreateUser( fixture.store , "Vera" , models.RoleViewer )
	admin_account , _ := models.CreateUser( fixture.store , "Ada" , models.RoleAdmin )
	viewer , user , admin := fixture.signIn( t , viewer_account.ID ) , fixture.signIn( t , fixture.alice.ID ) , fixture.signIn( t , admin_account.ID )

	_ , reply := batch( t , admin , checkin.set( "families" , "b" , 0 ) , checkin.set( "visits" , "c" , 0 ) , checkin.set( "settings" , "d" , 0 ) )
	if statuses( reply ) != "200 200 200" { t.Fatalf( "an admin's batch: %v" , reply ) }

	for name , client := range map[string]*browser{ "viewer": viewer , "user": user , "admin": admin } {
		for _ , path := range []string{ "/api/checkin/collections" , "/api/checkin/changes?since=0&limit=5&include_body=true" , "/api/checkin/collections/families/docs?include_body=true" , "/api/checkin/status" } {
			if status , reply := client.do( t , http.MethodGet , path , nil ); status != 200 { t.Errorf( "%s GET %s: %d %v" , name , path , status , reply ) }
		}
	}
	if status , _ := batch( t , viewer , checkin.set( "families" , "a" , 0 ) ); status != 403 { t.Errorf( "a viewer wrote: %d" , status ) }

	mixed := []fiber.Map{ checkin.set( "families" , "a" , 0 ) , remove( "families" , "b" , nil ) , remove( "visits" , "c" , nil ) , remove( "settings" , "d" , nil ) , { "op": "set" , "collection": "elsewhere" , "id": "e" , "if_version": 0 , "body": checkin.seal( "families" , 1 ) } }
	if _ , reply := batch( t , user , checkin.set( "settings" , "pickup" , 0 ) , checkin.set( "settings" , "d" , 1 ) ); statuses( reply ) != "403 403" { t.Errorf( "a user changed a setting: %v" , reply ) }
	status , reply := send( t , user , "/api/checkin/docs/batch" , fiber.Map{ "atomic": true , "ops": mixed } )
	if status != 409 || reply[ "error" ] != "batch_refused" || statuses( reply ) != "424 403 403 403 403" { t.Errorf( "an atomic batch: %d %v" , status , reply ) }
	if _ , ids , _ := feedPage( t , user , 3 , "" ); ids != "" { t.Errorf( "a refused atomic batch wrote %q" , ids ) }
	if status , reply = batch( t , user , mixed... ); status != 200 || statuses( reply ) != "200 403 403 403 403" { t.Errorf( "a user's mixed batch: %d %v" , status , reply ) }
	if _ , reply = batch( t , admin , remove( "families" , "b" , nil ) , remove( "visits" , "c" , 2 ) ); statuses( reply ) != "200 200" { t.Errorf( "an admin's deletes: %v" , reply ) }

	// The public website's settings are the owner's. An admin's API key syncs them.
	owner_id , _ := models.OwnerID( fixture.store )
	for _ , id := range []string{ "site-public_url" , "website-key" } {
		if _ , reply = batch( t , admin , checkin.set( "settings" , id , 0 ) , checkin.set( "settings" , "other-" + id , 0 ) ); statuses( reply ) != "403 200" { t.Errorf( "another admin set %s: %v" , id , reply ) }
		if _ , reply = batch( t , fixture.signIn( t , owner_id ) , checkin.set( "settings" , id , 0 ) ); statuses( reply ) != "200" { t.Errorf( "the owner set %s: %v" , id , reply ) }
		if _ , reply = batch( t , admin , remove( "settings" , id , nil ) ); statuses( reply ) != "403" { t.Errorf( "another admin deleted %s: %v" , id , reply ) }
	}

	key , _ , err := models.IssueAPIKey( fixture.store , admin_account.ID , "sync" , models.RoleAdmin , 0 )
	if err != nil { t.Fatal( err ) }
	if _ , reply = fixture.withKey( t , key , http.MethodPost , "/api/checkin/docs/batch" , fiber.Map{ "ops": []fiber.Map{ checkin.set( "settings" , "website-key" , versionAt( t , fixture.store , "settings" , "website-key" ) ) } } ); statuses( reply ) != "200" { t.Errorf( "syncing the website key: %v" , reply ) }

	without := checkin.set( "families" , "f" , 0 )
	delete( without , "if_version" )
	if _ , reply = batch( t , admin , without ); result( reply , 0 )[ "error" ] != "if_version_required" { t.Errorf( "a write with no version: %v" , reply ) }
	misspelt := checkin.set( "families" , "f" , 0 )
	misspelt[ "if_verison" ] = 1
	if status , _ = batch( t , admin , misspelt ); status != 400 { t.Errorf( "a field nobody knows: %d" , status ) }
	if status , _ = batch( t , admin , checkin.set( "families" , "f" , 0 ) , remove( "families" , "f" , nil ) ); status != 400 { t.Errorf( "the same record twice: %d" , status ) }

	if status , _ := user.post( t , "/api/checkin/docs/batch" , fiber.Map{ "ops": mixed } ); status != 403 { t.Errorf( "no csrf token: %d" , status ) }
	if status , _ := fixture.browser().do( t , http.MethodGet , "/api/checkin/changes" , nil ); status != 401 { t.Errorf( "signed out: %d" , status ) }
	for _ , path := range []string{ "" , "/key" , "/key/records" , "/key/commit" } {
		if status , _ := send( t , user , "/api/admin/checkin" + path , fiber.Map{ "locks": checkin.locks , "key_id": "x" , "docs": []fiber.Map{ {} } } ); status != 403 { t.Errorf( "a user reached /api/admin/checkin%s: %d" , path , status ) }
	}
}

// TestCheckinCreate: one app, made once, from lockboxes that fit together.
func TestCheckinCreate( t *testing.T ) {
	fixture , checkin := newAuthFixture( t ) , newTestCheckin()
	owner := fixture.signIn( t , fixture.owner.ID )
	if status , reply := owner.do( t , http.MethodGet , "/api/checkin/changes" , nil ); status != 409 || reply[ "error" ] != "checkin_not_set_up" { t.Errorf( "no checkin yet: %d %v" , status , reply ) }
	if _ , reply := owner.do( t , http.MethodGet , "/api/checkin/status" , nil ); reply[ "ready" ] != false { t.Errorf( "status before: %v" , reply ) }

	other := newTestCheckin()
	for name , locks := range map[string]map[string]string{
		"none":            {},
		"one missing":     { "families": checkin.locks[ "families" ] , "visits": checkin.locks[ "visits" ] },
		"two checkin keys": { "families": checkin.locks[ "families" ] , "visits": checkin.locks[ "visits" ] , "settings": other.locks[ "settings" ] },
		"not lockboxes":   { "families": "{}" , "visits": "{}" , "settings": "{}" },
	} {
		if status , reply := send( t , owner , "/api/admin/checkin" , fiber.Map{ "locks": locks } ); status != 400 || reply[ "error" ] != "bad_lock" { t.Errorf( "%s: %d %v" , name , status , reply ) }
	}
	status , made := send( t , owner , "/api/admin/checkin" , fiber.Map{ "locks": checkin.locks } )
	if status != 201 || made[ "key_id" ] == "" { t.Fatalf( "creating it: %d %v" , status , made ) }
	if status , reply := send( t , owner , "/api/admin/checkin" , fiber.Map{ "locks": other.locks } ); status != 409 || reply[ "error" ] != "checkin_exists" { t.Errorf( "a second one: %d %v" , status , reply ) }
	if _ , reply := owner.do( t , http.MethodGet , "/api/checkin/status" , nil ); reply[ "ready" ] != true || reply[ "key_id" ] != made[ "key_id" ] { t.Errorf( "status after: %v" , reply ) }

	// A page holding another encryption key.
	if status , text := checkinGet( t , owner , "/api/checkin/changes" , map[string]string{ checkinKeyHeader: "another" } ); status != 409 || strings.Contains( text , "checkin_key_replaced" ) == false { t.Errorf( "another key: %d %s" , status , text ) }
	if status , _ := checkinGet( t , owner , "/api/checkin/changes" , map[string]string{ checkinKeyHeader: made[ "key_id" ].( string ) } ); status != 200 { t.Errorf( "the right key: %d" , status ) }
}

// TestCheckinVersions: a write is refused when the record moved on, a second
// send of one that worked is not another edit, and only a record sealed with
// this app's keys is kept.
func TestCheckinVersions( t *testing.T ) {
	fixture , checkin := checkinFixture( t )
	owner := fixture.signIn( t , fixture.owner.ID )
	first := checkin.set( "families" , "a" , 0 )
	_ , reply := batch( t , owner , first )
	at := versionOf( reply , 0 )
	if _ , reply = batch( t , owner , first ); result( reply , 0 )[ "repeated" ] != true || versionOf( reply , 0 ) != at { t.Errorf( "sent again: %v" , reply ) }
	_ , reply = batch( t , owner , checkin.set( "families" , "a" , 0 ) )
	if row := result( reply , 0 ); row[ "error" ] != "version_conflict" || row[ "live" ] != true || int( row[ "current_version" ].( float64 ) ) != at { t.Errorf( "made twice: %v" , reply ) }
	if _ , reply = batch( t , owner , checkin.set( "families" , "a" , at ) ); versionOf( reply , 0 ) != at + 1 { t.Errorf( "an edit: %v" , reply ) }
	if _ , reply = batch( t , owner , remove( "families" , "a" , at ) ); result( reply , 0 )[ "error" ] != "version_conflict" { t.Errorf( "a delete of an older version: %v" , reply ) }
	for range 2 {
		if _ , reply = batch( t , owner , remove( "families" , "a" , at + 1 ) ); statuses( reply ) != "200" || versionOf( reply , 0 ) != at + 2 { t.Errorf( "a delete, twice: %v" , reply ) }
	}
	if _ , reply = batch( t , owner , checkin.set( "families" , "a" , at + 2 ) ); result( reply , 0 )[ "error" ] != "version_conflict" { t.Errorf( "an edit of a deleted record: %v" , reply ) }
	if _ , reply = batch( t , owner , checkin.set( "families" , "a" , 0 ) ); versionOf( reply , 0 ) != at + 3 { t.Errorf( "made again: %v" , reply ) }

	plain := checkin.set( "families" , "x" , 0 )
	plain[ "body" ] = base64.StdEncoding.EncodeToString( []byte( strings.Repeat( "Fern Quill " , 20 ) ) )
	foreign := newTestCheckin().set( "families" , "y" , 0 )
	swapped := checkin.set( "families" , "z" , 0 )
	swapped[ "body" ] = checkin.seal( "visits" , 40 )
	_ , reply = batch( t , owner , plain , foreign , swapped )
	if statuses( reply ) != "400 409 409" || result( reply , 1 )[ "error" ] != "stale_key" { t.Errorf( "records this app did not seal: %v" , reply ) }
	large := fiber.Map{ "op": "set" , "collection": "families" , "id": "big" , "if_version": 0 , "body": checkin.seal( "families" , models.CheckinMaxDocBytes ) }
	if _ , reply = batch( t , owner , large ); statuses( reply ) != "413" { t.Errorf( "too large: %v" , reply ) }

	found := fiber.Map{ "docs": []fiber.Map{ { "collection": "families" , "id": "a" } , { "collection": "families" , "id": "none" } } }
	_ , reply = send( t , owner , "/api/checkin/docs/get" , found )
	rows , _ := reply[ "docs" ].( []any )
	if len( rows ) != 2 || rows[ 0 ].( map[string]any )[ "doc" ] == nil || rows[ 1 ].( map[string]any )[ "doc" ] != nil { t.Errorf( "read by id: %v" , reply ) }
}

// TestCheckinFeed: every change once and in order, in pages; and what a computer
// is told after a purge, and after the numbers went back.
func TestCheckinFeed( t *testing.T ) {
	fixture , checkin := checkinFixture( t )
	owner := fixture.signIn( t , fixture.owner.ID )
	batch( t , owner , checkin.set( "families" , "a" , 0 ) , checkin.set( "visits" , "b" , 0 ) , checkin.set( "families" , "c" , 0 ) )
	batch( t , owner , checkin.set( "families" , "a" , 1 ) , remove( "visits" , "b" , 2 ) )
	_ , ids , reply := feedPage( t , owner , 0 , "" )
	if ids != "c a -b" || reply[ "more" ] != false || reply[ "next_since" ] != float64( 5 ) { t.Errorf( "all of it: %q %v" , ids , reply ) }
	feed , _ := reply[ "feed" ].( string )
	if _ , ids , reply = feedPage( t , owner , 0 , "&limit=2" ); ids != "c a" || reply[ "more" ] != true { t.Errorf( "a page: %q %v" , ids , reply ) }
	if _ , ids , _ = feedPage( t , owner , 4 , "" ); ids != "-b" { t.Errorf( "the rest: %q" , ids ) }
	if status , _ , _ := feedPage( t , owner , 99 , "" ); status != 410 { t.Errorf( "ahead of the server: %d" , status ) }
	_ , reply = owner.do( t , http.MethodGet , "/api/checkin/collections/families/docs?limit=1" , nil )
	if reply[ "total" ] != float64( 2 ) || reply[ "next" ] != float64( 1 ) { t.Errorf( "a page of a list: %v" , reply ) }

	if removed , err := models.PurgeCheckin( fixture.store , time.Now().Add( models.CheckinTombstoneAge / 2 ) ); err != nil || removed != 0 { t.Errorf( "purged early: %d %v" , removed , err ) }
	if removed , err := models.PurgeCheckin( fixture.store , time.Now().Add( models.CheckinTombstoneAge + time.Hour ) ); err != nil || removed != 1 { t.Errorf( "purged: %d %v" , removed , err ) }
	if status , _ , _ := feedPage( t , owner , 3 , "" ); status != 410 { t.Errorf( "a computer that missed the delete: %d" , status ) }
	if status , ids , _ := feedPage( t , owner , 5 , "" ); status != 200 || ids != "" { t.Errorf( "one that heard it: %d %q" , status , ids ) }
	if _ , ids , _ := feedPage( t , owner , 0 , "" ); ids != "c a" { t.Errorf( "from the start: %q" , ids ) }
	// A record made again never has a version the deleted one had.
	if _ , reply = batch( t , owner , checkin.set( "visits" , "b" , 0 ) ); versionOf( reply , 0 ) != 6 { t.Errorf( "made again after a purge: %v" , reply ) }

	if err := models.FreshCheckinFeed( fixture.store ); err != nil { t.Fatal( err ) }
	if _ , _ , reply = feedPage( t , owner , 0 , "" ); reply[ "feed" ] == feed || reply[ "feed" ] == "" { t.Error( "the feed kept its id" ) }
	status , reply := send( t , owner , "/api/checkin/docs/batch" , fiber.Map{ "if_feed": feed , "ops": []fiber.Map{ checkin.set( "families" , "d" , 0 ) } } )
	if status != 409 || reply[ "error" ] != "feed_changed" { t.Errorf( "a write made against the old feed: %d %v" , status , reply ) }
}

// TestCheckinKeyReplaced: nothing changes until every record as it is now was
// sealed again, and afterwards nothing from the old key is left or taken.
func TestCheckinKeyReplaced( t *testing.T ) {
	fixture , old := checkinFixture( t )
	owner := fixture.signIn( t , fixture.owner.ID )
	batch( t , owner , old.set( "families" , "a" , 0 ) , old.set( "visits" , "b" , 0 ) )
	_ , before := owner.do( t , http.MethodGet , "/api/checkin/status" , nil )

	fresh := newTestCheckin()
	if status , _ := send( t , owner , "/api/admin/checkin/key" , fiber.Map{ "locks": old.locks } ); status != 400 { t.Errorf( "the same key again: %d" , status ) }
	_ , reply := send( t , owner , "/api/admin/checkin/key" , fiber.Map{ "locks": fresh.locks } )
	key_id := reply[ "key_id" ]
	stage := func( checkin *testCheckin , collection string , id string , version int ) ( status int , reply map[string]any ) {
		return send( t , owner , "/api/admin/checkin/key/records" , fiber.Map{ "key_id": key_id , "docs": []fiber.Map{ { "collection": collection , "id": id , "version": version , "body": checkin.seal( collection , 40 ) } } } )
	}
	commit := func() ( done bool , missing string ) {
		_ , reply := send( t , owner , "/api/admin/checkin/key/commit" , fiber.Map{ "key_id": key_id } )
		done , _ = reply[ "done" ].( bool )
		rows , _ := reply[ "missing" ].( []any )
		for _ , row := range rows { missing += row.( map[string]any )[ "id" ].( string ) + " " }
		return
	}
	if status , reply := stage( old , "families" , "a" , 1 ); status != 409 || reply[ "error" ] != "stale_key" { t.Errorf( "sealed with the old key: %d %v" , status , reply ) }
	stage( fresh , "families" , "a" , 1 )
	if done , missing := commit(); done || missing != "b " { t.Errorf( "one left: %v %q" , done , missing ) }
	stage( fresh , "visits" , "b" , 2 )

	// Another computer saves one and adds one, with the old key, meanwhile.
	if _ , reply := batch( t , owner , old.set( "families" , "a" , 1 ) , old.set( "families" , "c" , 0 ) ); statuses( reply ) != "200 200" { t.Fatalf( "working on meanwhile: %v" , reply ) }
	if done , missing := commit(); done || missing != "a c " { t.Errorf( "changed since: %v %q" , done , missing ) }
	if _ , reply := owner.do( t , http.MethodGet , "/api/checkin/status" , nil ); reply[ "key_id" ] != before[ "key_id" ] { t.Error( "the key changed before everything was sealed" ) }
	stage( fresh , "families" , "a" , 2 )
	stage( fresh , "families" , "c" , 4 )
	if done , missing := commit(); done == false { t.Fatalf( "all there: %q" , missing ) }

	if _ , text := checkinGet( t , owner , "/api/checkin/changes" , map[string]string{ checkinKeyHeader: before[ "key_id" ].( string ) } ); strings.Contains( text , "checkin_key_replaced" ) == false { t.Errorf( "a page with the old key: %s" , text ) }
	if _ , reply := batch( t , owner , old.set( "families" , "d" , 0 ) ); result( reply , 0 )[ "error" ] != "stale_key" { t.Errorf( "a write with the old key: %v" , reply ) }
	if _ , reply := batch( t , owner , fresh.set( "families" , "a" , 2 ) ); statuses( reply ) != "200" { t.Errorf( "a write with the new one: %v" , reply ) }
	docs , _ , err := models.CheckinList( fixture.store , "families" , 0 , 100 , 1 << 20 )
	if err != nil || len( docs ) != 2 { t.Fatalf( "%v %v" , docs , err ) }
	for _ , doc := range docs {
		raw , _ := base64.StdEncoding.DecodeString( doc.Body )
		if bytes.Equal( raw[ 1:17 ] , fresh.ids[ "families" ] ) == false { t.Errorf( "%s is still sealed with the old key" , doc.ID ) }
	}
	if status , _ := stage( fresh , "families" , "a" , 3 ); status != 409 { t.Errorf( "after it was finished: %d" , status ) }
	left := 0
	fixture.store.Read( func( tx *db.Tx ) error {
		return tx.Range( db.BucketCheckinStaged , nil , func( _ []byte , _ func( any ) error ) ( bool , error ) { left++; return true , nil } )
	} )
	if left != 0 { t.Errorf( "%d records left waiting" , left ) }
}
// TestCheckinComputerClears: a browser is told to delete its copy once its
// account is disabled or deleted, and never for a credential nobody knows.
func TestCheckinComputerClears( t *testing.T ) {
	fixture , _ := checkinFixture( t )
	status , reply := send( t , fixture.signIn( t , fixture.alice.ID ) , "/api/checkin/computers" , fiber.Map{} )
	computer , _ := reply[ "computer" ].( string )
	if status != 201 || computer == "" { t.Fatalf( "%d %v" , status , reply ) }
	must := func( credential string ) ( clear bool ) {
		status , reply := fixture.browser().post( t , "/api/checkin/computers/check" , fiber.Map{ "computer": credential } )
		if status != 200 { t.Errorf( "check: %d %v" , status , reply ) }
		clear , _ = reply[ "clear" ].( bool )
		return
	}
	if must( computer ) { t.Error( "cleared while the account is fine" ) }
	if err := models.SetUserDisabled( fixture.store , fixture.alice.ID , true ); err != nil { t.Fatal( err ) }
	if must( computer ) == false { t.Error( "not cleared once disabled" ) }
	for _ , wrong := range []string{ "" , "nonsense" , computer + "x" , computer[ : len( computer ) - 4 ] } {
		if must( wrong ) { t.Errorf( "cleared for %q" , wrong ) }
	}
	if _ , err := models.DeleteUser( fixture.store , fixture.alice.ID , 0 ); err != nil { t.Fatal( err ) }
	if must( computer ) == false { t.Error( "not cleared once deleted" ) }
}
