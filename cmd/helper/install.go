package main

import (
	bytes "bytes"
	json "encoding/json"
	errors "errors"
	fmt "fmt"
	log "log"
	io "io"
	http "net/http"
	os "os"
	filepath "path/filepath"
	runtime "runtime"
	strings "strings"
	time "time"

	service "github.com/8529398670/CheckInServer/server/service"
)

// program is the installed copy.
func program( folder string ) ( installed service.Program ) {
	installed = service.Program{ ID: "check-in-helper" , Name: "Check In" , Path: filepath.Join( folder , "checkin" ) }
	if runtime.GOOS == "windows" { installed.Path += ".exe" }
	return
}

// install copies this program to folder, for the app at address, spends
// the install token an admin made on Account on a helper token of its own,
// has the system start it now and keep it running, puts Check In among
// the computer's programs (it opens the app in the browser), and opens the
// checkin.
func install( folder string , arguments []string ) ( err error ) {
	if len( arguments ) != 2 {
		err = errors.New( "give the app's address and an install token, as the command on its Account page does" )
		return
	}
	checkin , err := checkinOrigin( arguments[ 0 ] )
	if err != nil { return }
	kept := newSettings( checkin )
	// A copy installed over this one gives its token up.
	replaces := ""
	if before , read_err := readSettings( folder ); read_err == nil && before.Checkin == checkin { replaces = before.Token }
	if kept.Token , err = register( checkin , strings.TrimSpace( arguments[ 1 ] ) , replaces ); err != nil { return }
	helper := program( folder )
	// No longer kept running first: the system would start the old copy again.
	if err = errors.Join( helper.Remove() , stopRunning( folder ) ); err != nil { return }
	if err = helper.Copy(); err != nil { return }
	if err = saveSettings( folder , kept ); err != nil { return }
	if err = helper.Start(); err != nil { return }
	if err = helper.MakeIcon(); err != nil { log.Printf( "the icon: %v" , err ) }
	for range 50 {
		if running() {
			log.Printf( "installed %s in %s for %s" , version , folder , checkin )
			// Where the install's command was typed: its last line.
			fmt.Println( "The print helper is installed and running. You can close this window." )
			err = openSite( checkin )
			return
		}
		time.Sleep( 200 * time.Millisecond )
	}
	err = errors.New( "it is installed, but did not start" )
	return
}

// register spends an install token on this helper's own token.
func register( checkin string , install_token string , replaces string ) ( token string , err error ) {
	name , _ := os.Hostname()
	body , err := json.Marshal( map[string]string{ "name": name , "replaces": replaces } )
	if err != nil { return }
	request , err := http.NewRequest( http.MethodPost , checkin + "/api/helper/register" , bytes.NewReader( body ) )
	if err != nil { return }
	request.Header.Set( "Content-Type" , "application/json" )
	request.Header.Set( tokenHeader , install_token )
	response , err := ( &http.Client{ Timeout: 30 * time.Second } ).Do( request )
	if err != nil { return }
	defer response.Body.Close()
	if response.StatusCode == http.StatusUnauthorized {
		err = errors.New( "the install token was refused: it works once, for 15 minutes. Make a new command on the app's Account page" )
		return
	}
	if response.StatusCode != http.StatusOK {
		err = fmt.Errorf( "registering with the checkin: %s" , response.Status )
		return
	}
	var reply struct {
		Token string `json:"token"`
	}
	if err = json.NewDecoder( io.LimitReader( response.Body , 64 << 10 ) ).Decode( &reply ); err != nil { return }
	if reply.Token == "" { err = errors.New( "the app sent no token" ) }
	token = reply.Token
	return
}

// uninstall removes it and its settings.
func uninstall( folder string ) ( err error ) {
	helper := program( folder )
	err = errors.Join( helper.Remove() , stopRunning( folder ) , helper.RemoveIcon() )
	if err != nil { return }
	log.Print( "uninstalled" )
	entries , err := os.ReadDir( folder )
	if err != nil { return }
	for _ , entry := range entries {
		// The log is still open, and Windows keeps a file that is.
		if entry.Name() == "helper.log" { continue }
		path := filepath.Join( folder , entry.Name() )
		var gone error
		for range 25 {
			if gone = os.RemoveAll( path ); gone == nil { break }
			// As in replace.
			time.Sleep( 200 * time.Millisecond )
		}
		err = errors.Join( err , gone )
	}
	return
}

// running says whether anything answers at the helper's address.
func running() ( answers bool ) {
	response , err := ( &http.Client{ Timeout: 2 * time.Second } ).Get( self + "/health" )
	if err != nil { return }
	response.Body.Close()
	answers = true
	return
}

// ask posts to the running copy, with the secret.
func ask( folder string , path string , timeout time.Duration ) ( reply map[string]any , err error ) {
	found , err := readSettings( folder )
	if err != nil { return }
	request , err := http.NewRequest( http.MethodPost , self + path , bytes.NewReader( nil ) )
	if err != nil { return }
	request.Header.Set( secretHeader , found.Secret )
	response , err := ( &http.Client{ Timeout: timeout } ).Do( request )
	if err != nil { return }
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		err = fmt.Errorf( "%s: %s" , path , response.Status )
		return
	}
	err = json.NewDecoder( response.Body ).Decode( &reply )
	return
}

// stopRunning ends the installed copy, and waits until it is gone.
func stopRunning( folder string ) ( err error ) {
	if running() == false { return }
	if _ , err = ask( folder , "/stop" , 5 * time.Second ); err != nil {
		err = fmt.Errorf( "another program is using %s: %w" , address , err )
		return
	}
	for range 50 {
		if running() == false { return }
		time.Sleep( 200 * time.Millisecond )
	}
	err = fmt.Errorf( "what is running on %s did not stop" , address )
	return
}

// openSite opens the app in the browser. The app's pages print through
// this program.
func openSite( checkin string ) ( err error ) {
	err = service.OpenBrowser( checkin )
	if err != nil { log.Printf( "open: %v" , err ) }
	return
}

// openCheckin opens the installed copy's app, and starts the helper when it
// is not running.
func openCheckin( folder string ) ( err error ) {
	found , err := readSettings( folder )
	if err != nil { return }
	if running() == false {
		if failed := program( folder ).Start(); failed != nil { log.Printf( "start: %v" , failed ) }
	}
	err = openSite( found.Checkin )
	return
}
