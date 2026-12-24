package service

import (
	errors "errors"
	fmt "fmt"
	log "log"
	os "os"
	exec "os/exec"
	filepath "path/filepath"
	strings "strings"
	syscall "syscall"
)

// systemd runs it as a service of the account, from when the computer starts,
// and starts it again whenever it ends. Where there is no systemd, the desktop
// starts what ~/.config/autostart lists at login. Desktops show what
// ~/.local/share/applications lists among the programs.

// serviceMark is set for the copy systemd runs.
const serviceMark = "CHECK_IN_SERVICE"

const unitFile = `[Unit]
Description=%s
StartLimitIntervalSec=0

[Service]
ExecStart=%s serve
Environment=` + serviceMark + `=1
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`

func ( program Program ) unitText() ( text string ) {
	// ExecStart's own quoting: % and $ are doubled.
	quoted := strings.NewReplacer( `\` , `\\` , `"` , `\"` , "%" , "%%" , "$" , "$$" ).Replace( program.Path )
	text = fmt.Sprintf( unitFile , program.ID , `"` + quoted + `"` )
	return
}

func ( program Program ) unit() ( name string ) {
	name = program.ID + ".service"
	return
}

func ( program Program ) unitPath() ( path string , err error ) {
	path , err = homeFile( ".config" , "systemd" , "user" , program.unit() )
	return
}

// hasSystemd says whether this account's systemd answers.
func hasSystemd() ( has bool ) {
	_ , err := run( "systemctl" , "--user" , "show-environment" )
	has = err == nil
	return
}

func ( program Program ) startService() ( err error ) {
	path , err := program.unitPath()
	if err != nil { return }
	if err = writeEntry( path , program.unitText() ); err != nil { return }
	for _ , each := range [][]string{ { "daemon-reload" } , { "enable" , program.unit() } , { "restart" , program.unit() } } {
		if _ , err = run( "systemctl" , append( []string{ "--user" } , each... )... ); err != nil { return }
	}
	// Without this it starts at sign-in, not with the computer.
	if _ , failed := run( "loginctl" , "--no-ask-password" , "enable-linger" ); failed != nil { log.Printf( "it will start at sign-in, not before: %v" , failed ) }
	return
}

func ( program Program ) removeService() ( err error ) {
	path , err := program.unitPath()
	if err != nil { return }
	if _ , missing := os.Stat( path ); os.IsNotExist( missing ) { return }
	if _ , err = run( "systemctl" , "--user" , "disable" , "--now" , program.unit() ); err != nil { return }
	if err = os.Remove( path ); err != nil { return }
	_ , err = run( "systemctl" , "--user" , "daemon-reload" )
	return
}

const entryFile = `[Desktop Entry]
Type=Application
Name=%s
Exec=%s %s
Terminal=false
Categories=Office;
`

func ( program Program ) entry( command string ) ( text string ) {
	// The Exec key's own quoting: a path in double quotes, with \ " ` $
	// escaped.
	quoted := strings.NewReplacer( `\` , `\\` , `"` , `\"` , "`" , "\\`" , "$" , `\$` ).Replace( program.Path )
	text = fmt.Sprintf( entryFile , program.Name , `"` + quoted + `"` , command )
	return
}

func homeFile( parts ...string ) ( path string , err error ) {
	home , err := os.UserHomeDir()
	path = filepath.Join( append( []string{ home } , parts... )... )
	return
}

func writeEntry( path string , text string ) ( err error ) {
	if err = os.MkdirAll( filepath.Dir( path ) , 0o755 ); err != nil { return }
	err = os.WriteFile( path , []byte( text ) , 0o644 )
	return
}

func ( program Program ) Start() ( err error ) {
	if hasSystemd() {
		err = program.startService()
		return
	}
	path , err := homeFile( ".config" , "autostart" , program.ID + ".desktop" )
	if err != nil { return }
	if err = writeEntry( path , program.entry( "serve" ) + "X-GNOME-Autostart-enabled=true\n" ); err != nil { return }
	started := exec.Command( program.Path , "serve" )
	started.Dir = program.folder()
	if err = started.Start(); err != nil { return }
	err = started.Process.Release()
	return
}

func ( program Program ) Remove() ( err error ) {
	err = errors.Join( program.removeService() , program.removeAutostart() )
	return
}

func ( program Program ) removeAutostart() ( err error ) {
	path , err := homeFile( ".config" , "autostart" , program.ID + ".desktop" )
	if err != nil { return }
	if err = os.Remove( path ); os.IsNotExist( err ) { err = nil }
	return
}

func ( program Program ) MakeIcon() ( err error ) {
	path , err := homeFile( ".local" , "share" , "applications" , program.ID + ".desktop" )
	if err != nil { return }
	err = writeEntry( path , program.entry( "open" ) )
	return
}

func ( program Program ) RemoveIcon() ( err error ) {
	path , err := homeFile( ".local" , "share" , "applications" , program.ID + ".desktop" )
	if err != nil { return }
	if err = os.Remove( path ); os.IsNotExist( err ) { err = nil }
	return
}

func OpenBrowser( address string ) ( err error ) {
	err = exec.Command( "xdg-open" , address ).Start()
	return
}

// Relaunch starts the newer copy: systemd does when this one ends. Without it,
// in a session of its own so that it outlives this one.
func ( program Program ) Relaunch() ( err error ) {
	if os.Getenv( serviceMark ) != "" {
		log.Print( "starting the newer copy" )
		os.Exit( 75 )
	}
	started := exec.Command( program.Path , "serve" )
	started.Dir = program.folder()
	started.SysProcAttr = &syscall.SysProcAttr{ Setsid: true }
	if err = started.Start(); err != nil { return }
	err = started.Process.Release()
	return
}
