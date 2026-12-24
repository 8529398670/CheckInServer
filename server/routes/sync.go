package routes

import (
	context "context"
	json "encoding/json"
	errors "errors"
	strings "strings"
	time "time"

	fiber "github.com/gofiber/fiber/v3"

	apidoc "github.com/8529398670/CheckInServer/server/apidoc"
	config "github.com/8529398670/CheckInServer/server/config"
	logs "github.com/8529398670/CheckInServer/server/logs"
	models "github.com/8529398670/CheckInServer/server/models"
	security "github.com/8529398670/CheckInServer/server/security"
	upstream "github.com/8529398670/CheckInServer/server/upstream"
)

// Syncing with the hosted app (server/upstream): the switch, how it stands, and
// the records changed in both places, which only an unlocked browser can merge.

const (
	syncCheckTimeout = 30 * time.Second
	syncHeldPage     = 50
)

// checkinChanged is for every route that saved a record: open pages read it
// again, and it is sent on.
func ( handlers *Handlers ) checkinChanged() {
	handlers.Changes.Tell( checkinTopic )
	handlers.Upstream.Changed()
}

func syncRefusal( cause error ) ( err error ) {
	err = cause
	var problem upstream.Problem
	switch {
	case errors.As( cause , &problem ): err = refuse( fiber.StatusConflict , problem.Error() )
	case errors.Is( cause , models.ErrUpstreamNotHeld ): err = refuse( fiber.StatusConflict , cause.Error() )
	}
	return
}

type syncReply struct {
	Mode     string     `json:"mode" jsonschema:"enum=offline,enum=on,enum=hosted" jsonschema_description:"offline: this program contacts no other server. on: it syncs with the hosted app. hosted: it is the hosted app."`
	Address  string     `json:"address" jsonschema_description:"The hosted app's. Empty for anyone but an admin."`
	HasKey   bool       `json:"has_key" jsonschema_description:"Whether an access key for that address is saved."`
	Unsent   int        `json:"unsent" jsonschema_description:"Records here the hosted app has not heard of."`
	Held     int        `json:"held" jsonschema_description:"Records changed in both places, waiting for an unlocked browser to merge them."`
	LastSync *time.Time `json:"last_sync" jsonschema_description:"When everything was last sent and received, or null."`
	Problem  string     `json:"problem" jsonschema_description:"Why the last sync did not finish, as an error code, or empty."`
}

// @route("GET /api/checkin/sync", summary="How syncing with the hosted app stands",
//     tag="Checkin", feature="checkin",
//     mcp_http="How this computer's sync stands, which its own Sync screen shows.",
// )
func ( handlers *Handlers ) syncStatus( c fiber.Ctx , in *apidoc.None ) ( reply *syncReply , err error ) {
	cfg := handlers.cfg()
	reply = &syncReply{ Mode: "offline" }
	if config.InContainer() {
		reply.Mode = "hosted"
		return
	}
	saved , err := models.GetUpstream( handlers.store( c ) )
	if err != nil { return }
	reply.LastSync , reply.HasKey = saved.LastSync , saved.Token != "" && saved.URL == cfg.Sync.Address
	if cfg.Sync.Enabled { reply.Mode , reply.Problem = "on" , saved.Problem }
	if security.ActorFrom( c ).IsAdmin() { reply.Address = cfg.Sync.Address }
	if reply.Unsent , reply.Held , err = models.UpstreamStanding( handlers.store( c ) ); err != nil { return nil , err }
	return
}

type saveSyncRequest struct {
	Enabled bool   `json:"enabled"`
	Address string `json:"address,omitempty" jsonschema:"maxLength=500" error:"address must be at most 500 characters"`
	Key     string `json:"key,omitempty" jsonschema:"maxLength=500" jsonschema_description:"An admin's API key of the hosted app. Left out, the saved one stays, if it is for the same address." error:"key must be at most 500 characters"`
}

// saveSync tries a new key before it is saved. Switching off needs nothing
// from the other side, and keeps the address and key for the next time.
//
// @route("POST /api/admin/checkin/sync", summary="Switch offline mode or syncing",
//     tag="Checkin", role=ADMIN, access=SESSION_ONLY, feature="checkin", errors=(409,),
//     description="enabled false is offline mode: this program contacts no other server from then on. enabled "
//         "true sends everything saved so far and brings in the rest. The key is stored encrypted and is in no "
//         "answer afterwards.",
// )
func ( handlers *Handlers ) saveSync( c fiber.Ctx , in *saveSyncRequest ) ( reply *syncReply , err error ) {
	if config.InContainer() { return nil , refuse( fiber.StatusConflict , "sync_hosted" ) }
	changes := map[string]any{ "sync.enabled": in.Enabled }
	if in.Enabled {
		address , address_err := upstream.Address( in.Address )
		if address_err != nil { return nil , refuse( fiber.StatusBadRequest , address_err.Error() ) }
		saved , saved_err := models.GetUpstream( handlers.store( c ) )
		if saved_err != nil { return nil , saved_err }
		key := strings.TrimSpace( in.Key )
		if key == "" && ( saved.Token == "" || saved.URL != address ) { return nil , refuse( fiber.StatusBadRequest , string( upstream.ErrNoKey ) ) }
		if key != "" {
			ctx , cancel := context.WithTimeout( c.Context() , syncCheckTimeout )
			defer cancel()
			if check_err := upstream.Check( ctx , address , key ); check_err != nil { return nil , syncRefusal( check_err ) }
			if err = models.SetUpstream( handlers.store( c ) , address , key ); err != nil { return }
		}
		changes[ "sync.address" ] = address
	}
	snapshot , err := handlers.Settings.Snapshot()
	if err != nil { return }
	if _ , save_err := handlers.Settings.Save( snapshot.Version , changes ); save_err != nil { return nil , settingsRefusal( save_err ) }
	handlers.audit( c , logs.KindAdmin , "sync switched" , fiber.Map{ "enabled": in.Enabled } )
	handlers.Upstream.Changed()
	return handlers.syncStatus( c , nil )
}

// @route("POST /api/checkin/sync/run", summary="Sync with the hosted app now",
//     tag="Checkin", feature="checkin", errors=(409,),
//     description="Starts it; GET /api/checkin/sync says how it went. 409 sync_off: this is offline mode.",
//     mcp_http="Starts this computer's own sync, which runs every minute anyway.",
// )
func ( handlers *Handlers ) runSync( c fiber.Ctx , in *apidoc.None ) ( reply *okReply , err error ) {
	if handlers.cfg().Sync.Enabled == false { return nil , refuse( fiber.StatusConflict , string( upstream.ErrOff ) ) }
	handlers.Upstream.Changed()
	reply = &okReply{ Ok: true }
	return
}

type heldRow struct {
	Collection    string `json:"collection"`
	ID            string `json:"id"`
	Base          string `json:"base" jsonschema_description:"The sealed record both sides started from. In each of these, empty is no record."`
	Mine          string `json:"mine" jsonschema_description:"The one here."`
	Version       int64  `json:"version" jsonschema_description:"Its version, 0 for no record."`
	Theirs        string `json:"theirs" jsonschema_description:"The hosted app's."`
	TheirsVersion int64  `json:"theirs_version"`
}

func ( heldRow ) APIName() ( name string ) { name = "CheckinHeld"; return }

type heldReply struct {
	Held []heldRow `json:"held"`
}

// @route("GET /api/checkin/held", summary="Records changed here and in the hosted app",
//     tag="Checkin", access=SESSION_ONLY, feature="checkin", errors=(409,),
//     description="Up to 50 of them, sealed. An unlocked browser merges each and saves it with POST /api/checkin/held. "
//         "Settings are listed for admins only, and the public website's address and key for the owner only.",
// )
func ( handlers *Handlers ) listHeld( c fiber.Ctx , in *apidoc.None ) ( reply *heldReply , err error ) {
	if _ , err = handlers.checkinOpen( c ); err != nil { return }
	rows , err := models.ListUpstreamHeld( handlers.store( c ) , syncHeldPage )
	if err != nil { return }
	reply = &heldReply{ Held: []heldRow{} }
	for _ , row := range rows {
		// Those wait for a browser that may change them.
		if row.Collection == checkinSettings && mayChangeSetting( c , row.ID ) == false { continue }
		reply.Held = append( reply.Held , heldRow{ Collection: row.Collection , ID: row.ID , Base: row.Base , Mine: row.Mine , Version: row.Version , Theirs: row.Theirs , TheirsVersion: row.Remote } )
	}
	return
}

type resolveHeldRequest struct {
	Collection    string `json:"collection"`
	ID            string `json:"id"`
	Body          string `json:"body,omitempty" jsonschema_description:"The merged record, sealed. Left out, the record is deleted, which only works where one side had deleted it."`
	Version       int64  `json:"version" jsonschema:"minimum=0" error:"version must be 0 or more"`
	TheirsVersion int64  `json:"theirs_version" jsonschema:"minimum=0" error:"theirs_version must be 0 or more"`
}

// @route("POST /api/checkin/held", summary="Save a merged record",
//     tag="Checkin", access=SESSION_ONLY, feature="checkin", errors=(403, 404, 409, 413),
//     description="Settings are for admins: 403 admin_only. The public website's address and key are for the owner: 403 owner_only. version and theirs_version are what GET /api/checkin/held gave. 409 not_held: it was merged "
//         "already. 409 version_conflict: it changed here meanwhile.",
// )
func ( handlers *Handlers ) resolveHeld( c fiber.Ctx , in *resolveHeldRequest ) ( reply *okReply , err error ) {
	if _ , err = handlers.checkinOpen( c ); err != nil { return }
	if models.ValidCheckinPlace( in.Collection , in.ID ) == false { return nil , refuse( fiber.StatusBadRequest , "bad_op" ) }
	if in.Collection == checkinSettings && security.ActorFrom( c ).IsAdmin() == false { return nil , refuse( fiber.StatusForbidden , "admin_only" ) }
	if in.Collection == checkinSettings && mayChangeSetting( c , in.ID ) == false { return nil , refuse( fiber.StatusForbidden , "owner_only" ) }
	op := models.CheckinOp{ Delete: in.Body == "" , Collection: in.Collection , ID: in.ID , Body: in.Body , IfVersion: &in.Version }
	if _ , err = models.ResolveUpstream( handlers.store( c ) , op , in.TheirsVersion ); err != nil { return nil , checkinRefusal( syncRefusal( err ) ) }
	handlers.checkinChanged()
	reply = &okReply{ Ok: true }
	return
}

// forwardsLinks: the public website belongs to the hosted app, so families'
// links are read and written there.
func ( handlers *Handlers ) forwardsLinks( c fiber.Ctx ) ( forwards bool , err error ) {
	cfg := handlers.cfg()
	if handlers.Upstream == nil || cfg.WebsiteSocketPath != "" || cfg.Sync.Enabled == false { return }
	saved , err := models.GetUpstream( handlers.store( c ) )
	forwards = err == nil && saved.Links
	return
}

func ( handlers *Handlers ) hostedLinks() ( reply *familyLinksReply , err error ) {
	raw , err := handlers.Upstream.Links()
	if err != nil { return nil , syncRefusal( err ) }
	reply = &familyLinksReply{}
	if json.Unmarshal( raw , reply ) != nil { return nil , syncRefusal( upstream.ErrNotTheApp ) }
	if reply.Links == nil { reply.Links = []familyLinkRow{} }
	return
}
