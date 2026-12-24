package main

import (
	bytes "bytes"
	sha256 "crypto/sha256"
	hex "encoding/hex"
	json "encoding/json"
	fmt "fmt"
	html "html"
	log "log"
	http "net/http"
	url "net/url"
	os "os"
	path "path"
	filepath "path/filepath"
	regexp "regexp"
	slices "slices"
	strings "strings"
	time "time"

	yaml "gopkg.in/yaml.v3"

	brand "github.com/8529398670/CheckInServer/server/brand"
)

// shared is every file of the app that the website also uses: path ->
// content type. Nothing else of static/ is served or even in the image
// (docker/site/Dockerfile copies the same list).
var shared = map[string]string{
	"/vendor/bootstrap.min.css":           "text/css; charset=utf-8",
	"/vendor/bootstrap-icons.min.css":     "text/css; charset=utf-8",
	"/vendor/fonts/bootstrap-icons.woff2": "font/woff2",
	"/vendor/qrcode.js":                   "text/javascript; charset=utf-8",
	"/css/style.css":                      "text/css; charset=utf-8",
	"/js/dom.js":                          "text/javascript; charset=utf-8",
	"/js/i18n.js":                         "text/javascript; charset=utf-8",
	"/js/checkin/pieces.js":                "text/javascript; charset=utf-8",
	"/js/checkin/phone_code.js":            "text/javascript; charset=utf-8",
	"/js/checkin/look.js":                  "text/javascript; charset=utf-8",
	"/js/checkin/pass.js":                  "text/javascript; charset=utf-8",
	"/js/checkin/print_page.js":            "text/javascript; charset=utf-8",
	"/js/checkin/family_form.js":           "text/javascript; charset=utf-8",
}

// own is the website's own files, in site/www.
var own = map[string]string{
	"/site/site.css":        "text/css; charset=utf-8",
	"/site/phone.js":        "text/javascript; charset=utf-8",
	"/site/home.js":         "text/javascript; charset=utf-8",
	"/site/join.js":         "text/javascript; charset=utf-8",
}

// words is what the website shows out of config/language.yaml: all of site,
// and these of the app's, which are the form's. A name ending in _ is
// every key that starts with it.
var words = []string{
	"field_" , "add_child" , "remove_child" , "add_pickup" , "remove_pickup" , "male" , "female" , "name_needed" , "pass_label",
}

// asked is a script or stylesheet as a page asks for it.
var asked = regexp.MustCompile( `(src|href)="(/[^"?]+\.(?:js|css))"` )

const htmlType = "text/html; charset=utf-8"

type file struct {
	kind    string
	content []byte
	tag     string
}

func newFile( kind string , content []byte ) ( made file ) {
	sum := sha256.Sum256( content )
	made = file{ kind: kind , content: content , tag: `"` + hex.EncodeToString( sum[ :12 ] ) + `"` }
	return
}

type site struct {
	settings Settings
	files    map[string]file
	headers  map[string]string
	links    *links
}

func newSite( settings Settings , root string ) ( made *site , err error ) {
	made = &site{ settings: settings , files: map[string]file{} , links: newLinks( settings.Checkin ) }
	read := func( at string , kind string , name string ) {
		var content []byte
		if err != nil { return }
		if content , err = os.ReadFile( filepath.Join( root , name ) ); err == nil { made.files[ at ] = newFile( kind , content ) }
	}
	for at , kind := range shared { read( at , kind , "static" + at ) }
	for at , kind := range own { read( at , kind , "site/www/" + path.Base( at ) ) }
	read( "/" , htmlType , "site/www/index.html" )
	read( "/join" , htmlType , "site/www/join.html" )
	read( "/sw.js" , "text/javascript; charset=utf-8" , "site/www/sw.js" )
	read( "/api/language" , "application/json" , "config/language.yaml" )
	if err != nil { return }
	language , err := phoneWords( made.files[ "/api/language" ].content )
	if err != nil { return }
	made.files[ "/api/language" ] = newFile( "application/json" , language )

	look := brand.From( settings.Name , settings.Accent , settings.Initials , brand.LookStyle1 )
	shown := `<span class="site-name">` + html.EscapeString( look.Name ) + `</span>`
	if logo , kind := readLogo( settings.Logo ); logo != nil {
		made.files[ "/logo" ] = newFile( kind , logo )
		shown = `<img src="/logo" alt="` + html.EscapeString( look.Name ) + `">`
	}
	// The app's own icon, or the letters without one.
	icon , _ := os.ReadFile( filepath.Join( root , "static" , brand.OwnIcon ) )
	icons := brand.Bodies( look , icon )
	made.files[ "/icon.svg" ] = newFile( "image/svg+xml" , icons[ "/icon.svg" ] )
	made.files[ "/icon.png" ] = newFile( "image/png" , icons[ "/icon-512.png" ] )
	made.files[ "/icon-192.png" ] = newFile( "image/png" , icons[ "/icon-192.png" ] )
	made.files[ "/touch-icon.png" ] = newFile( "image/png" , icons[ "/apple-touch-icon.png" ] )
	made.files[ "/site/brand.css" ] = newFile( "text/css; charset=utf-8" , brandCSS( look ) )
	manifest , err := json.Marshal( map[string]any{
		"name": look.Name , "short_name": look.Name , "start_url": "/" , "display": "standalone" , "background_color": "#ffffff" , "theme_color": look.Accent,
		"icons": []map[string]string{ { "src": "/icon.png" , "sizes": "512x512" , "type": "image/png" } , { "src": "/icon.svg" , "sizes": "any" , "type": "image/svg+xml" } },
	} )
	if err != nil { return }
	made.files[ "/manifest.webmanifest" ] = newFile( "application/manifest+json" , manifest )
	calendar := ""
	if settings.Calendar != "" { calendar = `<iframe class="site-calendar" title="Calendar" src="` + html.EscapeString( settings.Calendar ) + `"></iframe>` }
	fill := strings.NewReplacer( "{{key}}" , html.EscapeString( settings.Key ) , "{{calendar}}" , calendar , "{{name}}" , html.EscapeString( look.Name ) , "{{accent}}" , look.Accent , "{{brand}}" , shown )
	// Pages ask for each script and stylesheet by its content: /site/phone.js?v=...
	// A proxy like Cloudflare can tell phones to keep those for hours, whatever
	// Cache-Control says here, and an old script cannot read a new code.
	versioned := map[string]string{}
	for _ , at := range []string{ "/" , "/join" } {
		page := asked.ReplaceAllStringFunc( fill.Replace( string( made.files[ at ].content ) ) , func( found string ) string {
			parts := asked.FindStringSubmatch( found )
			wanted , ok := made.files[ parts[ 2 ] ]
			if ok == false { return found }
			versioned[ parts[ 2 ] ] = parts[ 2 ] + "?v=" + strings.Trim( wanted.tag , `"` )
			return parts[ 1 ] + `="` + versioned[ parts[ 2 ] ] + `"`
		} )
		made.files[ at ] = newFile( htmlType , []byte( page ) )
	}

	// The service worker names its copy after everything in it, so a change to
	// any file is a new copy.
	list , whole := []string{} , sha256.New()
	for at := range made.files {
		if at != "/sw.js" { list = append( list , at ) }
	}
	slices.Sort( list )
	for _ , at := range list { fmt.Fprintln( whole , at , made.files[ at ].tag ) }
	for index , at := range list {
		if address , ok := versioned[ at ]; ok { list[ index ] = address }
	}
	encoded , err := json.Marshal( list )
	if err != nil { return }
	worker := strings.NewReplacer( "{{release}}" , hex.EncodeToString( whole.Sum( nil )[ :8 ] ) , `"{{files}}"` , string( encoded ) )
	made.files[ "/sw.js" ] = newFile( made.files[ "/sw.js" ].kind , []byte( worker.Replace( string( made.files[ "/sw.js" ].content ) ) ) )

	frames := "'none'"
	if calendar , _ := url.Parse( settings.Calendar ); calendar != nil && calendar.Host != "" { frames = "https://" + calendar.Host }
	made.headers = map[string]string{
		// QR codes are drawn from data: and saved as blob: pictures.
		"Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; " +
			"connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-src " + frames + "; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
		"X-Frame-Options":                   "DENY",
		"X-Content-Type-Options":            "nosniff",
		"Referrer-Policy":                   "no-referrer",
		"Permissions-Policy":                "geolocation=(), microphone=(), camera=(), payment=(), usb=()",
		"Cross-Origin-Opener-Policy":        "same-origin",
		"Cross-Origin-Resource-Policy":      "same-origin",
		"X-Permitted-Cross-Domain-Policies": "none",
		"Strict-Transport-Security":         "max-age=63072000",
		// Kept copies are checked each time, so a fix reaches phones at once. A
		// proxy may change this for scripts and styles, which have versions.
		"Cache-Control": "no-cache",
	}
	return
}

// readLogo is the picture at name and its type, or nil: the name is shown
// instead of a file that is missing or no picture.
func readLogo( name string ) ( content []byte , kind string ) {
	if name == "" { return }
	content , err := os.ReadFile( name )
	if err != nil {
		log.Printf( "[start] no logo: %v" , err )
		return nil , ""
	}
	kind = http.DetectContentType( content )
	if slices.Contains( []string{ "image/png" , "image/jpeg" , "image/webp" } , kind ) == false {
		log.Printf( "[start] the logo is not a PNG, JPEG or WebP picture" )
		return nil , ""
	}
	return
}

// brandCSS is app.accent over style.css's own color. The second color is the
// accent made deep enough to read on a light page.
func brandCSS( look brand.Brand ) ( content []byte ) {
	on := brand.From( look.Name , look.Accent , look.Initials , brand.LookStyle2 ).Ink
	content = fmt.Appendf( nil , ":root { --app-accent: %s; --app-accent-fg: %s; --app-accent-text: %s; --app-link: %s; }\n" , look.Accent , on , look.Second , look.Second )
	return
}

// phoneWords is the part of language.yaml the website shows, as JSON.
func phoneWords( raw []byte ) ( encoded []byte , err error ) {
	var all struct {
		Site   map[string]string `yaml:"site"`
		Checkin map[string]string `yaml:"checkin"`
	}
	if err = yaml.Unmarshal( raw , &all ); err != nil { return }
	checkin := map[string]string{}
	for name , text := range all.Checkin {
		for _ , wanted := range words {
			if name == wanted || strings.HasSuffix( wanted , "_" ) && strings.HasPrefix( name , wanted ) { checkin[ name ] = text }
		}
	}
	encoded , err = json.Marshal( map[string]any{ "site": all.Site , "checkin": checkin } )
	return
}

func ( made *site ) ServeHTTP( w http.ResponseWriter , r *http.Request ) {
	for name , value := range made.headers { w.Header().Set( name , value ) }
	if r.URL.Path == "/keep" {
		keep( w , r )
		return
	}
	if strings.HasPrefix( r.URL.Path , "/link/" ) {
		made.links.ServeHTTP( w , r )
		return
	}
	if r.URL.Path == "/look" {
		made.links.look( w , r )
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set( "Allow" , "GET, HEAD" )
		http.Error( w , "Method not allowed" , http.StatusMethodNotAllowed )
		return
	}
	switch r.URL.Path {
	case "/api/health":
		w.Header().Set( "Content-Type" , "application/json" )
		w.Write( []byte( `{"ok":true}` ) )
		return
	case "/ical":
		if made.settings.ICal != "" {
			http.Redirect( w , r , made.settings.ICal , http.StatusFound )
			return
		}
	case "/favicon.ico":
		r.URL.Path = "/icon.png"
	}
	found , ok := made.files[ r.URL.Path ]
	if ok == false {
		http.Error( w , "Not found" , http.StatusNotFound )
		return
	}
	w.Header().Set( "Content-Type" , found.kind )
	w.Header().Set( "ETag" , found.tag )
	http.ServeContent( w , r , "" , time.Time{} , bytes.NewReader( found.content ) )
}
