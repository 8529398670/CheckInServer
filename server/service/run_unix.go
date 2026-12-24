//go:build !windows

package service

import (
	bytes "bytes"
	context "context"
	fmt "fmt"
	exec "os/exec"
	time "time"
)

// commandWait is how long a command of the system may take.
const commandWait = 45 * time.Second

// run answers what the command printed, in the error when it fails.
func run( command string , arguments ...string ) ( output []byte , err error ) {
	ctx , cancel := context.WithTimeout( context.Background() , commandWait )
	defer cancel()
	running := exec.CommandContext( ctx , command , arguments... )
	output , err = running.CombinedOutput()
	output = bytes.TrimSpace( output )
	if ctx.Err() != nil { err = ctx.Err() }
	if err != nil { err = fmt.Errorf( "%w %s" , err , output ) }
	return
}
