package config

import testing "testing"

// TestOfflineModeIsTheDefault: a fresh install contacts no other server.
func TestOfflineModeIsTheDefault( t *testing.T ) {
	useTestDefaults( t )
	file , err := Defaults()
	if err != nil { t.Fatal( err ) }
	if syncConfig( file ).Enabled || offline( file ) == false { t.Error( "sync is on by default" ) }
	file.Sync.Enabled = true
	if offline( file ) || syncConfig( file ).Enabled == false { t.Error( "sync.enabled does not switch it on" ) }
	inContainer( t , "/app/config/config.yaml" , "/app/data" )
	if syncConfig( file ).Enabled || offline( file ) { t.Error( "the hosted app syncs with itself, or is offline" ) }
}
