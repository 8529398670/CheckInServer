// Package service has the system start a program of this account at sign-in,
// keep it running, and show it among the computer's programs. The app itself
// (on a computer that runs its own) and the print helper (cmd/helper) both use
// it. No administrator is needed: everything is the account's own, as its
// printers are.
//
// The system starts the program with "serve", and Windows also with "keep"
// every minute, which must end at once when it already runs. Its icon runs
// "open".
package service

import (
	os "os"
	filepath "path/filepath"
	time "time"
)

// Program is one installed program.
type Program struct {
	// ID names it to the system, like check-in-server.
	ID string
	// Name is what people see, under its icon.
	Name string
	// Path is the program itself. It is started in the folder it is in.
	Path string
}

func ( program Program ) folder() ( folder string ) {
	folder = filepath.Dir( program.Path )
	return
}

// IsThis says whether what is running is the installed program.
func ( program Program ) IsThis() ( is bool ) {
	running , err := os.Executable()
	if err != nil { return }
	if same , _ := filepath.EvalSymlinks( running ); same != "" { running = same }
	installed , _ := filepath.EvalSymlinks( program.Path )
	is = installed == running
	return
}

// Copy puts what is running in the program's place. The old one must have
// ended.
func ( program Program ) Copy() ( err error ) {
	if program.IsThis() { return }
	running , err := os.Executable()
	if err != nil { return }
	content , err := os.ReadFile( running )
	if err != nil { return }
	if err = os.MkdirAll( program.folder() , 0o700 ); err != nil { return }
	err = Write( program.Path , content )
	return
}

// Write puts content in place of a program, never leaving half of one. It may
// be the one that is running: on Windows, only after it ended.
func Write( to string , content []byte ) ( err error ) {
	if err = os.WriteFile( to + ".new" , content , 0o700 ); err != nil { return }
	for range 25 {
		if err = os.Rename( to + ".new" , to ); err == nil { return }
		// Windows holds on to a program for a moment after it ends.
		time.Sleep( 200 * time.Millisecond )
	}
	return
}
