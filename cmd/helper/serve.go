package main

import (
	os "os"
	context "context"
	subtle "crypto/subtle"
	json "encoding/json"
	errors "errors"
	log "log"
	net "net"
	http "net/http"
	strings "strings"
	sync "sync"
	time "time"

	printing "github.com/8529398670/CheckInServer/server/printing"
)

// The page has this address in static/js/checkin/printer.js, and the app in
// its security policy (server/middleware).
const address = "127.0.0.1:28419"

// self is where another copy of this program reaches it.
const self = "http://" + address

const (
	// A logo is most of an order.
	maxBody = 1 << 20
	// Another copy of this program shows the secret in settings.json with it.
	secretHeader = "X-Helper-Secret"
)

type helper struct {
	folder string
	// checkin is the app's server, as an origin: the only page it prints
	// for.
	checkin string

	mu       sync.Mutex
	settings settings

	stop     func()
	// A newer copy is in place: serve ends with errUpdated.
	updated  bool

	labels *printing.Service
}

func serve( folder string , show bool ) ( err error ) {
	found , err := readSettings( folder )
	if err != nil {
		err = errors.New( "it is not installed: run the command from the app's Account screen" )
		return
	}
	ctx , stop := context.WithCancel( context.Background() )
	defer stop()
	transport := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           ( &net.Dialer{ Timeout: 10 * time.Second , KeepAlive: 30 * time.Second } ).DialContext,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 60 * time.Second,
		IdleConnTimeout:       90 * time.Second,
		ForceAttemptHTTP2:     true,
	}
	helper := &helper{ folder: folder , checkin: found.Checkin , settings: found , stop: stop , labels: printing.New() }
	// What an update left behind on Windows.
	_ = os.Remove( program( folder ).Path + ".old" )
	go helper.keepCurrent( ctx , &http.Client{ Transport: transport , Timeout: 5 * time.Minute } )
	// The printers are asked what paper they have now, so that the first tag
	// does not wait for one to wake.
	go func() { _ , _ = helper.labels.Status( "" ) }()

	server := &http.Server{ Addr: address , Handler: helper , ReadHeaderTimeout: 10 * time.Second , IdleTimeout: 2 * time.Minute , MaxHeaderBytes: 64 << 10 }
	listener , err := net.Listen( "tcp" , address )
	if err != nil { return }
	ended := make( chan error , 1 )
	go func() { ended <- server.Serve( listener ) }()
	log.Printf( "print helper %s on %s for %s" , version , address , found.Checkin )
	if show { go openSite( found.Checkin ) }
	select {
	case err = <-ended:
	case <-ctx.Done():
		// An order being printed is finished first.
		closing , cancel := context.WithTimeout( context.Background() , printing.SendWait )
		defer cancel()
		err = server.Shutdown( closing )
		if err == nil && helper.updated { err = errUpdated }
	}
	return
}

func ( helper *helper ) secret() ( secret string ) {
	helper.mu.Lock()
	secret = helper.settings.Secret
	helper.mu.Unlock()
	return
}

// bySecret says whether a request carries the secret in settings.json:
// another copy of this program, never a page.
func ( helper *helper ) bySecret( r *http.Request ) ( ok bool ) {
	secret := helper.secret()
	ok = secret != "" && r.Header.Get( "Origin" ) == "" && subtle.ConstantTimeCompare( []byte( r.Header.Get( secretHeader ) ) , []byte( secret ) ) == 1
	return
}

func ( helper *helper ) ServeHTTP( w http.ResponseWriter , r *http.Request ) {
	header := w.Header()
	header.Set( "Vary" , "Origin" )
	// Another name that leads here is a page trying to look like this
	// computer's own (DNS rebinding).
	if r.Host != address {
		refuse( w , http.StatusForbidden , "helper_refused" , "" )
		return
	}
	switch {
	// Another copy of this program: is one running here, and stop.
	case r.Method == http.MethodGet && r.URL.Path == "/health":
		// The app's page shows whether this runs (print_helper.js).
		if r.Header.Get( "Origin" ) == helper.checkin { header.Set( "Access-Control-Allow-Origin" , helper.checkin ) }
		answer( w , http.StatusOK , map[string]any{ "version": version } )
	case r.Method == http.MethodPost && r.URL.Path == "/stop":
		if helper.bySecret( r ) == false {
			refuse( w , http.StatusForbidden , "helper_refused" , "" )
			return
		}
		answer( w , http.StatusOK , map[string]any{ "stopping": true } )
		helper.stop()
	// The app's own page, and no other (checkin/printer.js).
	case r.Header.Get( "Origin" ) == helper.checkin && ( r.URL.Path == "/status" || r.URL.Path == "/print" || r.URL.Path == "/health" ):
		header.Set( "Cache-Control" , "no-store" )
		header.Set( "Access-Control-Allow-Origin" , helper.checkin )
		helper.printerRoutes( w , r )
	default:
		refuse( w , http.StatusForbidden , "helper_refused" , "" )
	}
}

func ( helper *helper ) printerRoutes( w http.ResponseWriter , r *http.Request ) {
	header := w.Header()
	switch r.Method + " " + r.URL.Path {
	case "OPTIONS /status" , "OPTIONS /print" , "OPTIONS /health":
		header.Set( "Access-Control-Allow-Methods" , "GET, POST" )
		header.Set( "Access-Control-Allow-Headers" , "Content-Type" )
		// Some browsers ask this before a page may reach this computer.
		if r.Header.Get( "Access-Control-Request-Private-Network" ) != "" { header.Set( "Access-Control-Allow-Private-Network" , "true" ) }
		w.WriteHeader( http.StatusNoContent )
	case "GET /status":
		status , err := helper.labels.Status( r.URL.Query().Get( "pin" ) )
		if err != nil {
			refusePrinting( w , err )
			return
		}
		answer( w , http.StatusOK , map[string]any{ "version": version , "printers": status.Printers , "pinned": status.Pinned } )
	case "POST /print": helper.print( w , r )
	default: refuse( w , http.StatusNotFound , "printer_refused" , "" )
	}
}

func ( helper *helper ) print( w http.ResponseWriter , r *http.Request ) {
	var asked printing.Order
	// Only this type makes a browser ask before it sends (CORS).
	if strings.HasPrefix( r.Header.Get( "Content-Type" ) , "application/json" ) == false || json.NewDecoder( http.MaxBytesReader( w , r.Body , maxBody ) ).Decode( &asked ) != nil {
		refuse( w , http.StatusBadRequest , printing.CodeInvalid , "" )
		return
	}
	printed , err := helper.labels.Print( asked )
	if err != nil {
		refusePrinting( w , err )
		return
	}
	answer( w , http.StatusOK , map[string]any{ "printed": printed } )
}

func refusePrinting( w http.ResponseWriter , err error ) {
	refused := printing.RefusalIn( err )
	log.Printf( "printing: %v" , refused )
	status := http.StatusConflict
	if refused.Code == printing.CodeInvalid || refused.Code == printing.CodeTooMany { status = http.StatusBadRequest }
	refuse( w , status , refused.Code , refused.Detail )
}

func answer( w http.ResponseWriter , status int , body map[string]any ) {
	w.Header().Set( "Content-Type" , "application/json" )
	w.Header().Set( "Cache-Control" , "no-store" )
	w.WriteHeader( status )
	_ = json.NewEncoder( w ).Encode( body )
}

// refuse answers with a code language.yaml has words for, and what the system
// said, if anything.
func refuse( w http.ResponseWriter , status int , code string , detail string ) {
	answer( w , status , map[string]any{ "error": code , "detail": detail } )
}
