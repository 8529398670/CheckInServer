package main

import (
	io "io"
	net "net"
	http "net/http"
	httptest "net/http/httptest"
	os "os"
	regexp "regexp"
	strings "strings"
	testing "testing"

	brand "github.com/8529398670/CheckInServer/server/brand"
)

var testKey = "B" + strings.Repeat( "A" , 86 )

func testSite( t *testing.T ) ( made *site ) {
	t.Helper()
	made , err := newSite( Settings{ Calendar: "https://calendar.google.com/calendar/embed?src=example" , ICal: "https://calendar.google.com/calendar/ical/example/public/basic.ics" , Key: testKey } , ".." )
	if err != nil { t.Fatal( err ) }
	return
}

func ask( made *site , method string , path string , body string , headers map[string]string ) ( answer *httptest.ResponseRecorder ) {
	request := httptest.NewRequest( method , "https://example.org" + path , strings.NewReader( body ) )
	for name , value := range headers { request.Header.Set( name , value ) }
	answer = httptest.NewRecorder()
	made.ServeHTTP( answer , request )
	return
}

// Every file a page asks for is served, and the image has every file the
// server reads.
func TestFiles( t *testing.T ) {
	made := testSite( t )
	source := regexp.MustCompile( `(?:src|href)="(/[^"]*)"` )
	for _ , page := range []string{ "/" , "/join" } {
		answer := ask( made , "GET" , page , "" , nil )
		if answer.Code != 200 || strings.Contains( answer.Body.String() , "{{" ) || strings.Contains( answer.Body.String() , testKey ) == false { t.Errorf( "%s: %d" , page , answer.Code ) }
		for _ , found := range source.FindAllStringSubmatch( answer.Body.String() , -1 ) {
			if got := ask( made , "GET" , found[ 1 ] , "" , nil ); got.Code != 200 { t.Errorf( "%s needs %s: %d" , page , found[ 1 ] , got.Code ) }
		}
	}
	dockerfile , err := os.ReadFile( "../docker/site/Dockerfile" )
	if err != nil { t.Fatal( err ) }
	for at := range shared {
		if strings.Contains( string( dockerfile ) , "static" + at + " " ) == false { t.Errorf( "docker/site/Dockerfile does not copy static%s" , at ) }
	}
	if worker := ask( made , "GET" , "/sw.js" , "" , nil ).Body.String(); strings.Contains( worker , "{{" ) || strings.Contains( worker , `"/join"` ) == false { t.Error( "the service worker was not filled in" ) }
}

// Pages and the service worker ask for every script and stylesheet by its
// version, so a phone never runs a kept one from before with a new page.
func TestVersions( t *testing.T ) {
	made := testSite( t )
	worker := ask( made , "GET" , "/sw.js" , "" , nil ).Body.String()
	for _ , page := range []string{ "/" , "/join" } {
		found := regexp.MustCompile( `(?:src|href)="(/[^"]*\.(?:js|css)[^"]*)"` ).FindAllStringSubmatch( ask( made , "GET" , page , "" , nil ).Body.String() , -1 )
		if len( found ) == 0 { t.Errorf( "%s asks for nothing" , page ) }
		for _ , each := range found {
			name , version , _ := strings.Cut( each[ 1 ] , "?v=" )
			if version == "" || `"` + version + `"` != made.files[ name ].tag { t.Errorf( "%s: %s has no version of its content" , page , each[ 1 ] ) }
			if strings.Contains( worker , `"` + each[ 1 ] + `"` ) == false || strings.Contains( worker , `"` + name + `"` ) { t.Errorf( "the service worker does not keep %s by its version" , each[ 1 ] ) }
		}
	}
}

// Every word the website's scripts ask for is in what it gets.
func TestWords( t *testing.T ) {
	made := testSite( t )
	language := string( made.files[ "/api/language" ].content )
	for _ , name := range []string{ "site/www/index.html" , "site/www/join.html" , "site/www/home.js" , "site/www/join.js" , "static/js/checkin/family_form.js" } {
		content , err := os.ReadFile( "../" + name )
		if err != nil { t.Fatal( err ) }
		for _ , found := range regexp.MustCompile( `(?:i18n(?:-attr)?="[^"]*site\.|(?:text|notice)\( [^"()]+ \? "|Phone\.(?:text|notice)\( "|CheckinPieces\.text\( "|word\( ")([a-z_]+)"` ).FindAllStringSubmatch( string( content ) , -1 ) {
			if strings.HasSuffix( found[ 1 ] , "_" ) == false && strings.Contains( language , `"` + found[ 1 ] + `":"` ) == false &&
				strings.Contains( "barcode add_barcode remove_barcode remove_barcode_confirm" , found[ 1 ] ) == false { t.Errorf( "%s: no words for %s" , name , found[ 1 ] ) }
		}
	}
	if strings.Contains( language , "website_key" ) || strings.Contains( language , "pin_wrong" ) { t.Error( "the app's own words are served" ) }
}

// The name, the color and the logo are the deployment's, whatever is in them.
func TestBrand( t *testing.T ) {
	picture := t.TempDir() + "/logo.png"
	if err := os.WriteFile( picture , brand.PNG( brand.From( "x" , "" , "" , "" ).Picture( 20 , true ) ) , 0o600 ); err != nil { t.Fatal( err ) }
	for _ , logo := range []string{ "" , picture , "site_test.go" , "missing" } {
		made , err := newSite( Settings{ Name: `Tots & "Co"` , Accent: "#ffe14d" , Logo: logo } , ".." )
		if err != nil { t.Fatal( err ) }
		page := ask( made , "GET" , "/" , "" , nil ).Body.String()
		if strings.Contains( page , "<title>Tots &amp; &#34;Co&#34;</title>" ) == false || strings.Contains( page , `content="#ffe14d"` ) == false { t.Errorf( "the name or color is missing:\n%s" , page ) }
		if strings.Contains( page , "<iframe" ) || strings.Contains( page , "{{" ) { t.Error( "a calendar without an address" ) }
		if has := strings.Contains( page , `src="/logo"` ); has != ( logo == picture ) || has != ( ask( made , "GET" , "/logo" , "" , nil ).Code == 200 ) { t.Errorf( "logo %q: %v" , logo , has ) }
		// A light color has dark text on it.
		if css := ask( made , "GET" , "/site/brand.css" , "" , nil ).Body.String(); strings.Contains( css , "--app-accent: #ffe14d; --app-accent-fg: #16121c;" ) == false { t.Error( css ) }
		for _ , icon := range []string{ "/icon.svg" , "/icon.png" , "/touch-icon.png" , "/favicon.ico" , "/manifest.webmanifest" } {
			if got := ask( made , "GET" , icon , "" , nil ); got.Code != 200 { t.Errorf( "%s: %d" , icon , got.Code ) }
		}
	}
}

func TestOnlyItsOwn( t *testing.T ) {
	made := testSite( t )
	for _ , path := range []string{ "/index.html" , "/js/checkin/desk.js" , "/js/app.js" , "/config/config.yaml" , "/../main.go" , "/static/js/dom.js" , "/api/me" , "/vendor/" , "/site/www/sw.js" } {
		if got := ask( made , "GET" , path , "" , nil ); got.Code != 404 { t.Errorf( "%s: %d" , path , got.Code ) }
	}
	if got := ask( made , "POST" , "/" , "" , nil ); got.Code != 405 { t.Errorf( "POST /: %d" , got.Code ) }
	if got := ask( made , "GET" , "/" , "" , nil ); strings.Contains( got.Header().Get( "Content-Security-Policy" ) , "frame-src https://calendar.google.com;" ) == false { t.Error( got.Header() ) }
}

func TestKeep( t *testing.T ) {
	made := testSite( t )
	good := map[string]string{ "Origin": "https://example.org" , "Content-Type": "application/json" }
	got := ask( made , "POST" , "/keep" , `{"pass":"9123456789","code":"CI1-ABC234"}` , good )
	cookies := strings.Join( got.Header().Values( "Set-Cookie" ) , "\n" )
	if got.Code != 204 || strings.Count( cookies , "Max-Age=34560000; Secure; SameSite=Strict" ) != 2 || strings.Contains( cookies , "checkin-pass=9123456789;" ) == false { t.Errorf( "%d %s" , got.Code , cookies ) }
	got = ask( made , "POST" , "/keep" , `{}` , good )
	if strings.Count( strings.Join( got.Header().Values( "Set-Cookie" ) , "\n" ) , "Max-Age=0" ) != 2 { t.Error( "forgetting does not remove the cookies" ) }
	for name , each := range map[string]struct{ body string; headers map[string]string; code int }{
		"another website": { `{"pass":"1"}` , map[string]string{ "Origin": "https://example.com" , "Content-Type": "application/json" } , 403 },
		"no origin":       { `{"pass":"1"}` , map[string]string{ "Content-Type": "application/json" } , 403 },
		"a form":          { `{"pass":"1"}` , map[string]string{ "Origin": "https://example.org" , "Content-Type": "text/plain" } , 403 },
		"not a barcode":   { `{"pass":"1; Domain=x"}` , good , 400 },
		"not a code":      { `{"code":"hello"}` , good , 400 },
		"too large":       { `{"code":"CI1-` + strings.Repeat( "A" , 5000 ) + `"}` , good , 400 },
	} {
		if got := ask( made , "POST" , "/keep" , each.body , each.headers ); got.Code != each.code || len( got.Header().Values( "Set-Cookie" ) ) > 0 { t.Errorf( "%s: %d" , name , got.Code ) }
	}
	if got := ask( made , "GET" , "/keep" , "" , nil ); got.Code != http.StatusMethodNotAllowed { t.Error( got.Code ) }
}

// A link's two calls go to the app's socket and nowhere else.
func TestLinks( t *testing.T ) {
	folder , err := os.MkdirTemp( "" , "ci" )
	if err != nil { t.Fatal( err ) }
	defer os.RemoveAll( folder )
	socket := folder + "/s"
	listener , err := net.Listen( "unix" , socket )
	if err != nil { t.Fatal( err ) }
	seen := []string{}
	checkin := &http.Server{ Handler: http.HandlerFunc( func( w http.ResponseWriter , r *http.Request ) {
		body , _ := io.ReadAll( r.Body )
		seen = append( seen , r.Method + " " + r.URL.Path + " " + string( body ) )
		if r.Method == "POST" { w.WriteHeader( 404 ) }
		w.Write( []byte( `{"card":"Q2FyZA"}` ) )
	} ) }
	go checkin.Serve( listener )

	made , err := newSite( Settings{ Key: testKey , Checkin: socket } , ".." )
	if err != nil { t.Fatal( err ) }
	good := map[string]string{ "Origin": "https://example.org" , "Content-Type": "application/json" }
	id := strings.Repeat( "a1" , 16 )
	got := ask( made , "GET" , "/link/" + id , "" , nil )
	if got.Code != 200 || got.Body.String() != `{"card":"Q2FyZA"}` || got.Header().Get( "Cache-Control" ) != "no-store" { t.Errorf( "a card: %d %s" , got.Code , got.Body ) }
	if got = ask( made , "POST" , "/link/" + id , `{"edit":"a"}` , good ); got.Code != 404 { t.Errorf( "the app's own answer: %d" , got.Code ) }
	for name , each := range map[string]struct{ method string; path string; headers map[string]string; code int }{
		"another website": { "POST" , "/link/" + id , map[string]string{ "Origin": "https://example.com" , "Content-Type": "application/json" } , 403 },
		"no origin":       { "POST" , "/link/" + id , nil , 403 },
		"another method":  { "DELETE" , "/link/" + id , good , 405 },
		"another path":    { "GET" , "/link/../api/checkin/links" , nil , 400 },
		"not an id":       { "GET" , "/link/x" , nil , 400 },
	} {
		if got := ask( made , each.method , each.path , "" , each.headers ); got.Code != each.code { t.Errorf( "%s: %d" , name , got.Code ) }
	}
	if want := "GET /links/" + id + " |POST /links/" + id + ` {"edit":"a"}`; strings.Join( seen , "|" ) != want { t.Errorf( "the app was asked %q" , seen ) }

	// Many calls from one visitor, whatever address of theirs, and not another's.
	from := func( address string ) ( code int ) { return ask( made , "GET" , "/link/" + id , "" , map[string]string{ "CF-Connecting-IP": address } ).Code }
	for range linkCalls { from( "2001:db8::1" ) }
	if from( "2001:db8::2" ) != 429 || from( "2001:db8:0:1::1" ) != 200 { t.Error( "the limit for one visitor" ) }

	checkin.Close()
	if got = ask( made , "GET" , "/link/" + id , "" , nil ); got.Code != 502 { t.Errorf( "a closed checkin: %d" , got.Code ) }
	if got = ask( testSite( t ) , "GET" , "/link/" + id , "" , nil ); got.Code != 503 { t.Errorf( "no socket: %d" , got.Code ) }
}
