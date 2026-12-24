package main

import (
	http "net/http"
	httptest "net/http/httptest"
	strings "strings"
	testing "testing"

	printing "github.com/8529398670/CheckInServer/server/printing"
	tag "github.com/8529398670/CheckInServer/server/printing/tag"
)

const checkinForTests = "https://checkin.example.org"

// testHelper is a helper for checkinForTests whose server is behind, if not nil.
func testHelper( t *testing.T , behind *httptest.Server ) ( made *helper , printed *int , stopped *bool ) {
	t.Helper()
	printed , stopped = new( int ) , new( bool )
	folder := t.TempDir()
	made = &helper{ folder: folder , checkin: checkinForTests , settings: settings{ Checkin: checkinForTests , Secret: "secret" } , stop: func() { *stopped = true } , labels: &printing.Service{
		Printers: func() ( []printing.Printer , error ) { return []printing.Printer{ { Name: "Labels" } } , nil } ,
		Send: func( string , int , tag.Look , []tag.Tag ) ( on printing.Paper , err error ) { *printed++; return } } }
	if behind != nil { made.checkin = behind.URL }
	return
}

type call struct {
	method , path , origin , kind , body , secret string
	host string
}

func ( helper *helper ) try( each call ) ( answer *httptest.ResponseRecorder ) {
	request := httptest.NewRequest( each.method , each.path , strings.NewReader( each.body ) )
	request.Host = address
	if each.host != "" { request.Host = each.host }
	if each.origin != "" { request.Header.Set( "Origin" , each.origin ) }
	if each.kind != "" { request.Header.Set( "Content-Type" , each.kind ) }
	if each.secret != "" { request.Header.Set( secretHeader , each.secret ) }
	answer = httptest.NewRecorder()
	helper.ServeHTTP( answer , request )
	return
}

// Only the app's own page may print.
func TestWhoMayPrint( t *testing.T ) {
	helper , printed , stopped := testHelper( t , nil )
	good := `{"printer":"Labels","speed":2,"width":2.25,"height":4,"rotation":90,"logo":"","tags":[{"main":"Ana","extra":"","code":""}]}`
	many := strings.Replace( good , `[{` , `[` + strings.Repeat( `{},` , printing.MaxTags ) + `{` , 1 )
	json_kind := "application/json"
	for _ , each := range []struct{ name string; call call; status , printed int }{
		{ "the checkin" , call{ method: "POST" , path: "/print" , origin: checkinForTests , kind: json_kind , body: good } , 200 , 1 },
		{ "a page from this computer" , call{ method: "POST" , path: "/print" , origin: self , kind: json_kind , body: good } , 403 , 0 },
		{ "another site" , call{ method: "POST" , path: "/print" , origin: "https://example.com" , kind: json_kind , body: good } , 403 , 0 },
		{ "the app without https" , call{ method: "POST" , path: "/print" , origin: "http://checkin.example.org" , kind: json_kind , body: good } , 403 , 0 },
		{ "no origin" , call{ method: "POST" , path: "/print" , kind: json_kind , body: good } , 403 , 0 },
		{ "another name for this computer" , call{ method: "POST" , path: "/print" , origin: checkinForTests , kind: json_kind , body: good , host: "evil.example:28419" } , 403 , 0 },
		{ "a plain form" , call{ method: "POST" , path: "/print" , origin: checkinForTests , kind: "text/plain" , body: good } , 400 , 0 },
		{ "an unknown printer" , call{ method: "POST" , path: "/print" , origin: checkinForTests , kind: json_kind , body: strings.Replace( good , "Labels" , "-o" , 1 ) } , 409 , 0 },
		{ "too many" , call{ method: "POST" , path: "/print" , origin: checkinForTests , kind: json_kind , body: many } , 400 , 0 },
		{ "a huge page" , call{ method: "POST" , path: "/print" , origin: checkinForTests , kind: json_kind , body: strings.Replace( good , `"width":2.25` , `"width":4000` , 1 ) } , 400 , 0 },
		{ "the question before" , call{ method: "OPTIONS" , path: "/print" , origin: checkinForTests } , 204 , 0 },
		{ "the question of another site" , call{ method: "OPTIONS" , path: "/print" , origin: "https://example.com" } , 403 , 0 },
		{ "a page stopping it" , call{ method: "POST" , path: "/stop" , origin: checkinForTests , kind: json_kind , body: "{}" } , 403 , 0 },
		{ "a page with the secret" , call{ method: "POST" , path: "/stop" , origin: self , secret: "secret" } , 403 , 0 },
		{ "the wrong secret" , call{ method: "POST" , path: "/stop" , secret: "guess" } , 403 , 0 },
		{ "a page anywhere else" , call{ method: "GET" , path: "/" , origin: checkinForTests } , 403 , 0 },
	} {
		*printed = 0
		answer := helper.try( each.call )
		allowed := answer.Header().Get( "Access-Control-Allow-Origin" )
		if answer.Code != each.status || *printed != each.printed { t.Errorf( "%s: %d, printed %d: %s" , each.name , answer.Code , *printed , answer.Body ) }
		if each.status == http.StatusForbidden && allowed != "" { t.Errorf( "%s: may read the answer" , each.name ) }
	}
	if *stopped { t.Error( "stopped without the secret" ) }
	if answer := helper.try( call{ method: "POST" , path: "/stop" , secret: "secret" } ); answer.Code != 200 || *stopped == false { t.Errorf( "the secret did not stop it: %d" , answer.Code ) }
}

func TestCheckinOrigin( t *testing.T ) {
	for address , want := range map[string]string{
		"https://Checkin.example.org/check-in": "https://checkin.example.org" , "https://checkin.example.org:443": "https://checkin.example.org",
		"https://checkin.example.org:8443": "https://checkin.example.org:8443" , "http://localhost:28417": "http://localhost:28417",
		"http://checkin.example.org": "" , "checkin.example.org": "" , "*": "" , "": "" ,
	} {
		if origin , err := checkinOrigin( address ); origin != want || ( err == nil ) != ( want != "" ) { t.Errorf( "%q: %q, %v" , address , origin , err ) }
	}
}

// Any page may find something answering, but only the app's reads it.
func TestTheCheckinSeesItRuns( t *testing.T ) {
	helper , _ , _ := testHelper( t , nil )
	for origin , want := range map[string]string{ checkinForTests: checkinForTests , "https://example.com": "" , "": "" } {
		answer := helper.try( call{ method: "GET" , path: "/health" , origin: origin } )
		if got := answer.Header().Get( "Access-Control-Allow-Origin" ); answer.Code != 200 || got != want { t.Errorf( "%q: %d, allowed %q" , origin , answer.Code , got ) }
	}
}
