package service

import (
	strings "strings"
	testing "testing"
)

// systemd reads \ " % and $ in a path as its own.
func TestUnitQuotesThePath( t *testing.T ) {
	text := Program{ ID: "check-in" , Path: `/home/a "b" 100%/$c/checkin` }.unitText()
	if want := `ExecStart="/home/a \"b\" 100%%/$$c/checkin" serve` + "\n"; strings.Contains( text , want ) == false { t.Errorf( "no %q in\n%s" , want , text ) }
}
