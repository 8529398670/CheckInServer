package routes

import (
	bytes "bytes"
	json "encoding/json"
	errors "errors"
	time "time"

	fiber "github.com/gofiber/fiber/v3"

	apidoc "github.com/8529398670/CheckInServer/server/apidoc"
	logs "github.com/8529398670/CheckInServer/server/logs"
	models "github.com/8529398670/CheckInServer/server/models"
	security "github.com/8529398670/CheckInServer/server/security"
)

// The app's records, kept in the app's database
// (models/checkin_records.go) and worked on in signed-in browsers. They are
// sealed in the browser: this server sees ids, sizes and times, and never a
// name or the key that opens them. What it adds is who may do what:
//
//   - A viewer reads, a user also writes, and only an admin deletes a family
//     or a visit, starts the app, or replaces its key.
//   - An API key gets here only to pass sealed records on: another copy of this
//     app syncs with one (server/upstream). It cannot open them, so there is no
//     MCP tool for any of it, and replacing the key takes a browser.
//
// The paths under /api/checkin and their answers are those E2EEDB's browser
// client expects (static/js/checkin/docs_*.js), less its /api.

// checkinTopic is what open pages hear when a record changed.
const checkinTopic = "checkin"

const (
	// checkinKeyHeader is the id of the encryption key the page holds. One that was
	// replaced is told so, before it fetches records it cannot open.
	checkinKeyHeader = "X-Checkin-Key"
	// checkinPageBytes ends a page of records early, so a request cannot ask
	// for gigabytes.
	checkinPageBytes = 8 << 20
	checkinBatchMax  = 100
)

var (
	errCheckinReplaced = errors.New( "checkin_key_replaced" )
)

// checkinCollections is where a record may be written.
var checkinCollections = map[string]bool{ "families": true , "visits": true , checkinSettings: true }

// checkinSettings is what every computer uses, the pickup codes among them. The
// server cannot read which setting a record is, so only an admin writes any.
const checkinSettings = "settings"

// checkinOwnerSettings are the settings only the owner's browser may change: the
// public website's address and its key (static/js/checkin/rules.js, desk.js).
var checkinOwnerSettings = map[string]bool{ "site-public_url": true , "website-key": true }

// mayChangeSetting is whether this account may change the setting id. An admin's
// API key may change any: it is how another copy of the app syncs, and that one
// asked its own owner.
func mayChangeSetting( c fiber.Ctx , id string ) ( result bool ) {
	actor := security.ActorFrom( c )
	if actor.IsAdmin() == false { return }
	result = checkinOwnerSettings[ id ] == false || actor.ViaAPIKey() || security.IsOwner( c )
	return
}

// RequireCheckin makes /api/checkin answer 404 while checkin.enabled is off.
func ( handlers *Handlers ) RequireCheckin( c fiber.Ctx ) ( err error ) {
	if handlers.cfg().Checkin.Enabled == false {
		err = notFound( c , "not found" )
		return
	}
	err = c.Next()
	return
}

// checkinRefusal is the answer to what the store said no with, or cause itself
// when that is a failure of the server.
func checkinRefusal( cause error ) ( err error ) {
	var conflict *models.CheckinConflict
	err = cause
	switch {
	case errors.As( cause , &conflict ):
		err = refuse( fiber.StatusConflict , "version_conflict" , fiber.Map{ "current_version": conflict.Current , "live": conflict.Live } )
	case errors.Is( cause , models.ErrCheckinNotFound ):
		err = refuse( fiber.StatusNotFound , cause.Error() )
	case errors.Is( cause , models.ErrCheckinBadBody ) , errors.Is( cause , models.ErrCheckinBadLock ):
		err = refuse( fiber.StatusBadRequest , cause.Error() )
	case errors.Is( cause , models.ErrCheckinTooLarge ):
		err = refuse( fiber.StatusRequestEntityTooLarge , cause.Error() , fiber.Map{ "max_bytes": models.CheckinMaxDocBytes } )
	case errors.Is( cause , models.ErrCheckinSyncExpired ):
		err = refuse( fiber.StatusGone , cause.Error() )
	case errors.Is( cause , models.ErrCheckinNotSetUp ) , errors.Is( cause , models.ErrCheckinExists ) , errors.Is( cause , models.ErrCheckinStaleKey ) ,
		errors.Is( cause , models.ErrCheckinFeedChanged ) , errors.Is( cause , models.ErrCheckinNotReplacing ) ,
		errors.Is( cause , errCheckinReplaced ):
		err = refuse( fiber.StatusConflict , cause.Error() )
	}
	return
}

// checkinOpen is the app's state, once the page is known to hold the key
// in use.
func ( handlers *Handlers ) checkinOpen( c fiber.Ctx ) ( state *models.CheckinState , err error ) {
	state , err = models.GetCheckinState( handlers.store( c ) )
	if key := c.Get( checkinKeyHeader ); err == nil && key != "" && key != state.KeyID { err = errCheckinReplaced }
	if err != nil { err = checkinRefusal( err ) }
	return
}

// checkinDocRow is one record. Body is left out of a list that did not ask for
// bodies, and of a delete.
type checkinDocRow struct {
	Collection string    `json:"collection"`
	ID         string    `json:"id"`
	Version    int64     `json:"version" jsonschema_description:"Goes up by one on every write and delete."`
	Seq        int64     `json:"seq" jsonschema_description:"Change number, for GET /api/checkin/changes?since=."`
	UpdatedAt  time.Time `json:"updated_at"`
	Size       int       `json:"size" jsonschema_description:"Bytes of ciphertext; 0 for a delete."`
	Deleted    bool      `json:"deleted"`
	Body       string    `json:"body,omitempty" jsonschema_description:"The sealed record, in base64. Only the encryption key opens it."`
}

func ( checkinDocRow ) APIName() ( name string ) { name = "CheckinRecord"; return }

func newCheckinDocRow( doc models.CheckinDoc , with_body bool ) ( row checkinDocRow ) {
	row = checkinDocRow{ Collection: doc.Collection , ID: doc.ID , Version: doc.Version , Seq: doc.Seq , UpdatedAt: doc.UpdatedAt , Size: doc.Size , Deleted: doc.Deleted }
	if with_body { row.Body = doc.Body }
	return
}

type checkinPageRequest struct {
	Offset int `json:"offset,omitempty" query:"offset" jsonschema:"minimum=0" error:"offset must be 0 or more"`
	Limit  int `json:"limit,omitempty" query:"limit" jsonschema:"minimum=1,maximum=1000" error:"limit must be 1-1000"`
}

func checkinLimit( limit int ) int {
	if limit == 0 { return 200 }
	return limit
}

type checkinCollectionRow struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Parent    string    `json:"parent"`
	Position  int       `json:"position"`
	Version   int64     `json:"version"`
	UpdatedAt time.Time `json:"updated_at"`
	Lock      string    `json:"lock,omitempty" jsonschema_description:"The collection's keys, sealed with the encryption key."`
	Count     int       `json:"count"`
	Bytes     int64     `json:"bytes"`
}

func ( checkinCollectionRow ) APIName() ( name string ) { name = "CheckinCollection"; return }

type checkinCollectionsReply struct {
	Collections  []checkinCollectionRow `json:"collections"`
	Total        int                   `json:"total"`
	MaxDocBytes  int                   `json:"max_doc_bytes"`
	MaxBatch     int                   `json:"max_batch"`
	MaxBodyBytes int                   `json:"max_body_bytes" jsonschema_description:"Largest one request may be, as sent."`
}

// @route("GET /api/checkin/collections", summary="The app's collections",
//     tag="Checkin", feature="checkin", errors=(409,),
//     description="Each collection with its sealed keys and what it holds, all in one page. 409 "
//         "checkin_not_set_up: the records were not set up. 409 checkin_key_replaced: the key this page holds is not "
//         "the one in use.",
//     mcp_http="Sealed records, which no agent can open. Another copy of this app syncs with them.",
// )
func ( handlers *Handlers ) checkinListCollections( c fiber.Ctx , in *apidoc.None ) ( reply *checkinCollectionsReply , err error ) {
	state , err := handlers.checkinOpen( c )
	if err != nil { return }
	counts , err := models.CheckinCounts( handlers.store( c ) )
	if err != nil { return }
	rows := []checkinCollectionRow{ { ID: models.CheckinRoot , Name: models.CheckinRoot , Version: 1 , UpdatedAt: state.At } }
	for index , id := range models.CheckinCollections {
		rows = append( rows , checkinCollectionRow{ ID: id , Name: id , Parent: models.CheckinRoot , Position: index , Version: 1 , UpdatedAt: state.At , Lock: state.Locks[ id ] , Count: counts[ id ].Docs , Bytes: counts[ id ].Bytes } )
	}
	reply = &checkinCollectionsReply{ Collections: rows , Total: len( rows ) , MaxDocBytes: models.CheckinMaxDocBytes , MaxBatch: checkinBatchMax , MaxBodyBytes: handlers.cfg().BodyLimit }
	return
}

type checkinDocsRequest struct {
	Collection string `json:"collection" path:"collection"`
	checkinPageRequest
	IncludeBody string `json:"include_body,omitempty" query:"include_body" jsonschema:"enum=true" error:"include_body must be true"`
}

type checkinDocsReply struct {
	Docs  []checkinDocRow `json:"docs"`
	Total int            `json:"total"`
	Next  *int           `json:"next" jsonschema_description:"The next page's offset, or null."`
}

// @route("GET /api/checkin/collections/{collection}/docs", summary="One collection's records",
//     tag="Checkin", access=SESSION_ONLY, feature="checkin", errors=(404, 409),
//     description="Sealed records by id, a page at a time. A page ends early at 8 MiB of them.",
// )
func ( handlers *Handlers ) checkinListDocs( c fiber.Ctx , in *checkinDocsRequest ) ( reply *checkinDocsReply , err error ) {
	if _ , known := checkinCollections[ in.Collection ]; known == false {
		err = refuse( fiber.StatusNotFound , "no such collection" )
		return
	}
	if _ , err = handlers.checkinOpen( c ); err != nil { return }
	docs , total , err := models.CheckinList( handlers.store( c ) , in.Collection , in.Offset , checkinLimit( in.Limit ) , checkinPageBytes )
	if err != nil { return }
	reply = &checkinDocsReply{ Docs: []checkinDocRow{} , Total: total }
	for _ , doc := range docs { reply.Docs = append( reply.Docs , newCheckinDocRow( doc , in.IncludeBody != "" ) ) }
	if end := in.Offset + len( docs ); end < total { reply.Next = &end }
	return
}

type checkinChangesRequest struct {
	Since       int64  `json:"since,omitempty" query:"since" jsonschema:"minimum=0" error:"since must be 0 or more"`
	Limit       int    `json:"limit,omitempty" query:"limit" jsonschema:"minimum=1,maximum=1000" error:"limit must be 1-1000"`
	IncludeBody string `json:"include_body,omitempty" query:"include_body" jsonschema:"enum=true" error:"include_body must be true"`
}

type checkinChangesReply struct {
	Feed      string         `json:"feed" jsonschema_description:"Names this run of change numbers. When it is another one, start again from 0 and keep what was not sent."`
	Changes   []checkinDocRow `json:"changes"`
	NextSince int64          `json:"next_since"`
	More      bool           `json:"more"`
}

// @route("GET /api/checkin/changes", summary="What changed in the checkin",
//     tag="Checkin", feature="checkin", errors=(409, 410),
//     description="Every sealed write and delete after change number since, oldest first. 410 sync_expired: "
//         "start again from 0.",
//     mcp_http="Sealed records, which no agent can open. Another copy of this app syncs with them.",
// )
func ( handlers *Handlers ) checkinChanges( c fiber.Ctx , in *checkinChangesRequest ) ( reply *checkinChangesReply , err error ) {
	if _ , err = handlers.checkinOpen( c ); err != nil { return }
	page , err := models.CheckinChanges( handlers.store( c ) , in.Since , checkinLimit( in.Limit ) , checkinPageBytes )
	if err != nil {
		err = checkinRefusal( err )
		return
	}
	reply = &checkinChangesReply{ Feed: page.Feed , Changes: []checkinDocRow{} , NextSince: in.Since , More: page.More }
	for _ , doc := range page.Docs {
		reply.Changes = append( reply.Changes , newCheckinDocRow( doc , in.IncludeBody != "" ) )
		reply.NextSince = doc.Seq
	}
	return
}

type checkinRef struct {
	Collection string `json:"collection"`
	ID         string `json:"id"`
}

type checkinGetRequest struct {
	Docs []checkinRef `json:"docs" jsonschema:"minItems=1,maxItems=100" error:"docs must name 1-100 records"`
}

type checkinFoundRow struct {
	checkinRef
	Doc *checkinDocRow `json:"doc,omitempty" jsonschema_description:"Left out when there is none."`
}

func ( checkinFoundRow ) APIName() ( name string ) { name = "CheckinFound"; return }

type checkinGetReply struct {
	Docs []checkinFoundRow `json:"docs" jsonschema_description:"One for each asked for, in order."`
	More bool             `json:"more" jsonschema_description:"The answer ended early, at 8 MiB: ask again for the rest."`
}

// @route("POST /api/checkin/docs/get", summary="Read family records by id",
//     tag="Checkin", access=SESSION_ONLY, feature="checkin", errors=(404, 409),
//     description="The page uses it when a save met someone else's.",
// )
func ( handlers *Handlers ) checkinGetDocs( c fiber.Ctx , in *checkinGetRequest ) ( reply *checkinGetReply , err error ) {
	if _ , err = handlers.checkinOpen( c ); err != nil { return }
	places := [][2]string{}
	for _ , ref := range in.Docs {
		if models.ValidCheckinPlace( ref.Collection , ref.ID ) == false {
			err = refuse( fiber.StatusNotFound , "no such collection" )
			return
		}
		places = append( places , [2]string{ ref.Collection , ref.ID } )
	}
	docs , err := models.CheckinGet( handlers.store( c ) , places )
	if err != nil { return nil , checkinRefusal( err ) }
	reply = &checkinGetReply{ Docs: []checkinFoundRow{} }
	used := 0
	for index , doc := range docs {
		row := checkinFoundRow{ checkinRef: in.Docs[ index ] }
		if doc != nil {
			if used += doc.Size; index > 0 && used > checkinPageBytes { reply.More = true; return }
			found := newCheckinDocRow( *doc , true )
			row.Doc = &found
		}
		reply.Docs = append( reply.Docs , row )
	}
	return
}

// checkinOp is one write or delete.
type checkinOp struct {
	Op         string `json:"op"`
	Collection string `json:"collection"`
	ID         string `json:"id"`
	Body       string `json:"body,omitempty"`
	IfVersion  *int64 `json:"if_version,omitempty"`
}

// UnmarshalJSON refuses a field it does not know: an if_version spelled wrong
// would otherwise be a write with no condition.
func ( op *checkinOp ) UnmarshalJSON( raw []byte ) ( err error ) {
	type plain checkinOp
	decoder := json.NewDecoder( bytes.NewReader( raw ) )
	decoder.DisallowUnknownFields()
	err = decoder.Decode( ( *plain )( op ) )
	return
}

type checkinBatchRequest struct {
	Atomic bool       `json:"atomic,omitempty"`
	IfFeed string     `json:"if_feed,omitempty" jsonschema:"maxLength=64"`
	Ops    []checkinOp `json:"ops" jsonschema:"minItems=1,maxItems=100" error:"ops must be 1-100 writes and deletes"`
}

// checkinOpRefused is why this account may not send op, or nil. if_version is
// required for a write: without it one would replace whatever is there, and a
// second send of one whose answer was lost would count as another edit.
func checkinOpRefused( c fiber.Ctx , op checkinOp ) ( refused error ) {
	is_admin := security.ActorFrom( c ).IsAdmin()
	switch {
	case checkinCollections[ op.Collection ] == false:
		refused = refuse( fiber.StatusForbidden , "no such collection" )
	case models.ValidCheckinPlace( op.Collection , op.ID ) == false || ( op.Op != "set" && op.Op != "delete" ) || ( op.IfVersion != nil && *op.IfVersion < 0 ):
		refused = refuse( fiber.StatusBadRequest , "bad_op" )
	case op.IfVersion == nil && op.Op == "set":
		refused = refuse( fiber.StatusBadRequest , "if_version_required" )
	case is_admin == false && ( op.Op == "delete" || op.Collection == checkinSettings ):
		refused = refuse( fiber.StatusForbidden , "admin_only" )
	case op.Collection == checkinSettings && mayChangeSetting( c , op.ID ) == false:
		refused = refuse( fiber.StatusForbidden , "owner_only" )
	}
	return
}

// checkinResultRow is what became of one op.
type checkinResultRow struct {
	Status         int           `json:"status" jsonschema_description:"200, 400, 403, 404, 409 or 413. 424 not_applied: fine by itself, but atomic was set and another op was refused."`
	Collection     string        `json:"collection"`
	ID             string        `json:"id"`
	Doc            *checkinDocRow `json:"doc,omitempty" jsonschema_description:"On 200: the record as it is now, without its body."`
	Repeated       bool          `json:"repeated,omitempty" jsonschema_description:"An earlier send of this already did it."`
	Error          string        `json:"error,omitempty"`
	CurrentVersion any           `json:"current_version,omitempty" jsonschema_description:"With version_conflict; 0 when there is no such record."`
	Live           any           `json:"live,omitempty" jsonschema_description:"With version_conflict: whether there is such a record."`
	MaxBytes       any           `json:"max_bytes,omitempty" jsonschema_description:"With doc_too_large."`
}

func ( checkinResultRow ) APIName() ( name string ) { name = "CheckinResult"; return }

func newCheckinResultRow( op checkinOp , result models.CheckinOpResult , applied bool ) ( row checkinResultRow , err error ) {
	row = checkinResultRow{ Collection: op.Collection , ID: op.ID , Repeated: result.Repeated }
	switch {
	case result.Err != nil:
		var refused *refusal
		if errors.As( checkinRefusal( result.Err ) , &refused ) == false { return row , result.Err }
		row.Status , row.Error = refused.status , refused.message
		row.CurrentVersion , row.Live , row.MaxBytes = refused.extra[ "current_version" ] , refused.extra[ "live" ] , refused.extra[ "max_bytes" ]
	case applied == false && result.Repeated == false:
		row.Status , row.Error = fiber.StatusFailedDependency , "not_applied"
	default:
		doc := newCheckinDocRow( result.Doc , false )
		row.Status , row.Doc = fiber.StatusOK , &doc
	}
	return
}

type checkinBatchReply struct {
	Results []checkinResultRow `json:"results" jsonschema_description:"One for each op, in order."`
}

// checkinBatch takes saved-up work. What this account may not do is refused op
// by op and the rest goes on: refusing the request whole would leave a
// computer's queue stuck behind one delete.
//
// @route("POST /api/checkin/docs/batch", summary="Save and delete family records",
//     tag="Checkin", feature="checkin", errors=(409, 413),
//     description="Up to 100 writes and deletes in one transaction, with one result for each op. Safe to send "
//         "again as it was after a lost answer. Deleting, and anything in settings, is for admins: for anyone "
//         "else that op's result is 403 admin_only and the others still apply. The public website's address and "
//         "key are for the owner: 403 owner_only for another admin's session. With atomic, any refusal is 409 "
//         "batch_refused and nothing is written. 409 feed_changed: the numbers if_version came from went back.",
//     mcp_http="Sealed records, which no agent can open. Another copy of this app syncs with them.",
// )
func ( handlers *Handlers ) checkinBatch( c fiber.Ctx , in *checkinBatchRequest ) ( reply *checkinBatchReply , err error ) {
	if _ , err = handlers.checkinOpen( c ); err != nil { return }
	seen := map[checkinRef]bool{}
	ops := []models.CheckinOp{}
	for _ , op := range in.Ops {
		at := checkinRef{ op.Collection , op.ID }
		if seen[ at ] {
			err = refuse( fiber.StatusBadRequest , "ops has the same record twice" )
			return
		}
		seen[ at ] = true
		ops = append( ops , models.CheckinOp{ Delete: op.Op == "delete" , Collection: op.Collection , ID: op.ID , Body: op.Body , IfVersion: op.IfVersion , Refused: checkinOpRefused( c , op ) } )
	}
	results , applied , err := models.CheckinBatch( handlers.store( c ) , ops , in.IfFeed , in.Atomic )
	if err != nil {
		err = checkinRefusal( err )
		return
	}
	rows , wrote := make( []checkinResultRow , len( results ) ) , false
	for index , result := range results {
		if rows[ index ] , err = newCheckinResultRow( in.Ops[ index ] , result , applied ); err != nil { return }
		wrote = wrote || ( applied && result.Err == nil && result.Repeated == false )
	}
	if wrote { handlers.checkinChanged() }
	if applied == false {
		err = refuse( fiber.StatusConflict , "batch_refused" , fiber.Map{ "results": rows } )
		return
	}
	reply = &checkinBatchReply{ Results: rows }
	return
}

type checkinStatusReply struct {
	Ready     bool       `json:"ready" jsonschema_description:"Whether the app has been set up."`
	KeyID     string     `json:"key_id" jsonschema_description:"Which encryption key is in use. It says nothing about the key itself."`
	KeySince  *time.Time `json:"key_since" jsonschema_description:"When that key was made, or null."`
	WebsiteKey string    `json:"website_key" jsonschema_description:"The public half of the website key from config.yaml, or empty. Not a secret."`
}

// @route("GET /api/checkin/status", summary="Whether the app is set up",
//     tag="Checkin", feature="checkin",
//     mcp_http="Which key seals the records, for another copy of this app that syncs with this one.",
// )
func ( handlers *Handlers ) checkinStatus( c fiber.Ctx , in *apidoc.None ) ( reply *checkinStatusReply , err error ) {
	state , err := models.GetCheckinState( handlers.store( c ) )
	website := handlers.cfg().WebsiteKey
	if errors.Is( err , models.ErrCheckinNotSetUp ) { return &checkinStatusReply{ WebsiteKey: website } , nil }
	if err != nil { return }
	reply = &checkinStatusReply{ Ready: true , KeyID: state.KeyID , KeySince: &state.At , WebsiteKey: website }
	return
}

type checkinLocksRequest struct {
	Locks map[string]string `json:"locks" jsonschema_description:"Each collection's keys, sealed in the browser with the encryption key. Never the encryption key itself."`
}

type checkinKeyReply struct {
	KeyID string `json:"key_id"`
}

// createCheckin starts the checkin. The browser made its key, and nothing in
// the request opens a record.
//
// @route("POST /api/admin/checkin", summary="Create the checkin",
//     tag="Checkin", role=ADMIN, feature="checkin", status=201, errors=(409,),
//     description="There is one checkin. 409 checkin_exists: it was made already.",
//     mcp_http="Takes sealed keys that a browser made. Another copy of this app sends its own.",
// )
func ( handlers *Handlers ) createCheckin( c fiber.Ctx , in *checkinLocksRequest ) ( reply *checkinKeyReply , err error ) {
	state , err := models.CreateCheckin( handlers.store( c ) , in.Locks )
	if err != nil {
		err = checkinRefusal( err )
		return
	}
	handlers.audit( c , logs.KindAdmin , "checkin created" , fiber.Map{ "key_id": state.KeyID } )
	handlers.checkinChanged()
	reply = &checkinKeyReply{ KeyID: state.KeyID }
	return
}

// @route("POST /api/admin/checkin/key", summary="Start replacing the encryption key",
//     tag="Checkin", role=ADMIN, access=SESSION_ONLY, feature="checkin", errors=(409,),
//     description="For a lost computer. Follow with every record sealed again (POST /api/admin/checkin/key/records) "
//         "and POST /api/admin/checkin/key/commit. Until then nothing changes for anyone. Starting again drops "
//         "what an earlier start had.",
// )
func ( handlers *Handlers ) startCheckinKey( c fiber.Ctx , in *checkinLocksRequest ) ( reply *checkinKeyReply , err error ) {
	if _ , err = handlers.checkinOpen( c ); err != nil { return }
	key_id , err := models.StartCheckinKeys( handlers.store( c ) , in.Locks )
	if err != nil {
		err = checkinRefusal( err )
		return
	}
	handlers.audit( c , logs.KindAdmin , "encryption key replacement started" , fiber.Map{ "key_id": key_id } )
	reply = &checkinKeyReply{ KeyID: key_id }
	return
}

type checkinStageRow struct {
	checkinRef
	Version int64  `json:"version" jsonschema:"minimum=1" jsonschema_description:"The version it was sealed again from."`
	Body    string `json:"body"`
}

type checkinStageRequest struct {
	KeyID string           `json:"key_id"`
	Docs  []checkinStageRow `json:"docs" jsonschema:"minItems=1,maxItems=100" error:"docs must be 1-100 records"`
}

// @route("POST /api/admin/checkin/key/records", summary="Send records sealed with the new encryption key",
//     tag="Checkin", role=ADMIN, access=SESSION_ONLY, feature="checkin", errors=(409, 413),
//     description="They wait beside the live ones until the commit. 409 not_replacing: another replacement was "
//         "started, or this one was finished or dropped after a day.",
// )
func ( handlers *Handlers ) stageCheckinKey( c fiber.Ctx , in *checkinStageRequest ) ( reply *okReply , err error ) {
	ops := []models.CheckinOp{}
	for index := range in.Docs {
		doc := &in.Docs[ index ]
		if models.ValidCheckinPlace( doc.Collection , doc.ID ) == false {
			err = refuse( fiber.StatusBadRequest , "bad_op" )
			return
		}
		ops = append( ops , models.CheckinOp{ Collection: doc.Collection , ID: doc.ID , Body: doc.Body , IfVersion: &doc.Version } )
	}
	if err = models.StageCheckin( handlers.store( c ) , in.KeyID , ops ); err != nil {
		err = checkinRefusal( err )
		return
	}
	reply = &okReply{ Ok: true }
	return
}

type checkinCommitRequest struct {
	KeyID string `json:"key_id"`
}

type checkinCommitReply struct {
	Done    bool        `json:"done"`
	Missing []checkinRef `json:"missing" jsonschema_description:"When not done: up to 100 records to send first, because they were never sent or changed since."`
}

// @route("POST /api/admin/checkin/key/commit", summary="Finish replacing the encryption key",
//     tag="Checkin", role=ADMIN, access=SESSION_ONLY, feature="checkin", errors=(409,),
//     description="Puts every record sealed with the new key in place at once, or nothing. Afterwards a page "
//         "with the old key gets 409 checkin_key_replaced.",
// )
func ( handlers *Handlers ) commitCheckinKey( c fiber.Ctx , in *checkinCommitRequest ) ( reply *checkinCommitReply , err error ) {
	missing , err := models.CommitCheckinKeys( handlers.store( c ) , in.KeyID )
	if err != nil {
		err = checkinRefusal( err )
		return
	}
	reply = &checkinCommitReply{ Done: len( missing ) == 0 , Missing: []checkinRef{} }
	for _ , place := range missing { reply.Missing = append( reply.Missing , checkinRef{ place[ 0 ] , place[ 1 ] } ) }
	if reply.Done {
		handlers.audit( c , logs.KindAdmin , "encryption key replaced" , fiber.Map{ "key_id": in.KeyID } )
		handlers.checkinChanged()
	}
	return
}

type checkinComputerReply struct {
	Computer string `json:"computer" jsonschema_description:"This browser's credential, for POST /api/checkin/computers/check. Shown once."`
}

// @route("POST /api/checkin/computers", summary="Remember a browser that keeps an offline copy",
//     tag="Checkin", access=SESSION_ONLY, feature="checkin", status=201,
//     description="So that the browser can be told to delete its copy once this account is disabled or deleted.",
// )
func ( handlers *Handlers ) addCheckinComputer( c fiber.Ctx , in *apidoc.None ) ( reply *checkinComputerReply , err error ) {
	credential , err := models.AddCheckinComputer( handlers.store( c ) , security.UserFrom( c ).ID )
	if err != nil { return }
	reply = &checkinComputerReply{ Computer: credential }
	return
}

type checkinComputerCheckRequest struct {
	Computer string `json:"computer" jsonschema:"maxLength=300"`
}

type checkinComputerCheckReply struct {
	Clear bool `json:"clear" jsonschema_description:"Delete the offline copy: the account was disabled, expired or deleted. false for anything not known."`
}

// checkCheckinComputer is asked by a browser whose sign-in has ended, which is
// why it is public. It answers one thing, to whoever holds the credential.
//
// @route("POST /api/checkin/computers/check", summary="Whether a browser must delete its offline copy",
//     tag="Checkin", access=PUBLIC, feature="checkin",
// )
func ( handlers *Handlers ) checkCheckinComputer( c fiber.Ctx , in *checkinComputerCheckRequest ) ( reply *checkinComputerCheckReply , err error ) {
	reply = &checkinComputerCheckReply{}
	reply.Clear , err = models.CheckinComputerMustClear( handlers.store( c ) , in.Computer )
	return
}
