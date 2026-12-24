// Package local installs the app on a computer that runs its own copy, as a
// nursery's desk does: the program is copied beside its data, the system starts
// it at sign-in and keeps it running (server/service), and an icon opens it in
// the browser. Everything is the account's own, and nothing is downloaded.
package local

import (
	errors "errors"
	fmt "fmt"
	io "io"
	log "log"
	os "os"
	filepath "path/filepath"
	runtime "runtime"
	time "time"

	config "github.com/8529398670/CheckInServer/server/config"
	control "github.com/8529398670/CheckInServer/server/control"
	healthcheck "github.com/8529398670/CheckInServer/server/healthcheck"
	models "github.com/8529398670/CheckInServer/server/models"
	service "github.com/8529398670/CheckInServer/server/service"
)

// Commands is what Run takes, for the usage text.
const Commands = `  check-in-server install         install it for this account, and open it
  check-in-server open            open the installed copy in the browser
  check-in-server sign-in         open it signed in as the owner
  check-in-server uninstall       remove the program, and leave its data
`

const startWait = 30 * time.Second

func installed( name string ) ( program service.Program ) {
	program = service.Program{ ID: config.AppSlug , Name: name , Path: filepath.Join( config.DefaultAppDir() , "program" , config.AppSlug ) }
	if runtime.GOOS == "windows" { program.Path += ".exe" }
	return
}

// Is says whether command is one of Run's.
func Is( command string ) ( is bool ) {
	switch command {
	case "install" , "open" , "sign-in" , "uninstall" , "serve" , "keep": is = true
	}
	return
}

// Run carries out a command. serve and keep, which the system runs, start the
// server with start.
func Run( command string , start func() error ) ( err error ) {
	if config.InContainer() { return errors.New( "not in the container" ) }
	// The installed copy's own settings, not those of the folder this was
	// typed in.
	folder := filepath.Dir( installed( "" ).Path )
	if err = os.MkdirAll( folder , 0o700 ); err != nil { return }
	if err = os.Chdir( folder ); err != nil { return }
	switch command {
	case "keep":
		if healthcheck.Run() == nil { return }
		fallthrough
	case "serve":
		defer keepLog( config.DefaultAppDir() ).Close()
		if err = start(); err != nil { log.Printf( "[fatal] %v" , err ) }
		return
	}
	cfg , err := config.Load()
	if err != nil { return }
	program := installed( cfg.ProjectName )
	switch command {
	case "install": err = install( cfg , program )
	case "uninstall": err = uninstall( cfg , program )
	case "open":
		if err = running( program ); err == nil { err = service.OpenBrowser( cfg.URL ) }
	case "sign-in":
		if err = running( program ); err == nil { err = signIn( cfg ) }
	}
	return
}

// install puts this program in place of the one before it, with the data left
// as it is. A new one opens signed in.
func install( cfg *config.Config , program service.Program ) ( err error ) {
	_ , missing := os.Stat( cfg.DatabasePath )
	if err = errors.Join( program.Remove() , stop( cfg ) ); err != nil { return }
	if err = program.Copy(); err != nil { return }
	if err = program.Start(); err != nil { return }
	if err = program.MakeIcon(); err != nil { return fmt.Errorf( "the icon: %w" , err ) }
	if err = wait( true ); err != nil { return }
	fmt.Printf( "%s is installed and running at %s. You can close this window.\nIts data and settings are in %s\n" , program.Name , cfg.URL , cfg.AppDir )
	if os.IsNotExist( missing ) {
		err = signIn( cfg )
		return
	}
	err = service.OpenBrowser( cfg.URL )
	return
}

func uninstall( cfg *config.Config , program service.Program ) ( err error ) {
	if err = errors.Join( program.Remove() , stop( cfg ) , program.RemoveIcon() ); err != nil { return }
	// Windows keeps a program that is running, as this may be.
	if err = os.Remove( program.Path ); err != nil && ( os.IsNotExist( err ) || program.IsThis() ) { err = nil }
	if err == nil { fmt.Printf( "%s is removed. Its data is still in %s\n" , program.Name , cfg.AppDir ) }
	return
}

// running starts the installed program unless it already runs.
func running( program service.Program ) ( err error ) {
	if healthcheck.Run() == nil { return }
	if _ , missing := os.Stat( program.Path ); missing != nil { return errors.New( "it is not installed: run the install command" ) }
	if err = program.Start(); err == nil { err = wait( true ) }
	return
}

// signIn opens the browser with a login link for the owner that works once.
// Whoever can run this can read the data folder too.
func signIn( cfg *config.Config ) ( err error ) {
	client , err := control.Dial( cfg )
	if err != nil { return }
	defer client.Close()
	users , err := client.ListUsers()
	if err != nil { return }
	for _ , user := range users {
		if user.Owner == false { continue }
		made , failed := client.ReissueLogin( user.ID , models.LoginLinkRequest{} )
		if failed != nil { return failed }
		err = service.OpenBrowser( cfg.URL + "/login/" + made.Credential )
		return
	}
	err = errors.New( "there is no owner account" )
	return
}

// stop ends a copy that still runs, as on Windows, and waits until it is gone.
func stop( cfg *config.Config ) ( err error ) {
	if healthcheck.Run() != nil { return }
	client , err := control.Dial( cfg )
	if err != nil { return fmt.Errorf( "another program is using port %d: %w" , cfg.Port , err ) }
	defer client.Close()
	if err = client.Stop(); err != nil { return }
	err = wait( false )
	return
}

// wait is until the server answers, or no longer does.
func wait( answers bool ) ( err error ) {
	for until := time.Now().Add( startWait ); time.Now().Before( until ); time.Sleep( 200 * time.Millisecond ) {
		if ( healthcheck.Run() == nil ) == answers { return }
	}
	if answers {
		err = fmt.Errorf( "it did not start; %s says why" , filepath.Join( config.DefaultAppDir() , "service.log" ) )
	} else {
		err = errors.New( "the copy that is running did not stop" )
	}
	return
}

// keepLog also writes the log to service.log: started by the system, there is
// no window to read it in. It starts over once it is a megabyte.
func keepLog( folder string ) ( file *os.File ) {
	path := filepath.Join( folder , "service.log" )
	flags := os.O_CREATE | os.O_WRONLY | os.O_APPEND
	if info , err := os.Stat( path ); err == nil && info.Size() > 1 << 20 { flags |= os.O_TRUNC }
	file , err := os.OpenFile( path , flags , 0o600 )
	if err != nil { return }
	// The file first: without a window Stderr fails, and MultiWriter stops at
	// the first that does.
	log.SetOutput( io.MultiWriter( file , os.Stderr ) )
	return
}
