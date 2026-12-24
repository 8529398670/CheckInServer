package config

import testing "testing"

// TestSyncIsTheDefault: a fresh install syncs once it has an address, which it
// comes without.
func TestSyncIsTheDefault( t *testing.T ) {
	useTestDefaults( t )
	file , err := Defaults()
	if err != nil { t.Fatal( err ) }
	if result := syncConfig( file ); result.Enabled == false || result.Address != "" || offline( file ) { t.Errorf( "the default is %+v" , result ) }
	file.Sync.Enabled = false
	if syncConfig( file ).Enabled || offline( file ) == false { t.Error( "sync.enabled does not switch it off" ) }
	file.Sync.Enabled = true
	inContainer( t , "/app/config/config.yaml" , "/app/data" )
	if syncConfig( file ).Enabled || offline( file ) { t.Error( "the hosted app syncs with itself, or is offline" ) }
}
