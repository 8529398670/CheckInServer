package routes

import (
	sha512 "crypto/sha512"
	hex "encoding/hex"
	errors "errors"
	io "io"
	fs "io/fs"
	os "os"
	filepath "path/filepath"
	strings "strings"
	sync "sync"
	time "time"

	fiber "github.com/gofiber/fiber/v3"

	apidoc "github.com/8529398670/CheckInServer/server/apidoc"
	db "github.com/8529398670/CheckInServer/server/db"
	logs "github.com/8529398670/CheckInServer/server/logs"
	models "github.com/8529398670/CheckInServer/server/models"
	security "github.com/8529398670/CheckInServer/server/security"
)

// The print helper: the program in cmd/helper, which prints name tags on a
// computer for the app's pages in its browser. Nothing here is public.
// An admin makes an install token on Account (POST /api/helper/install); the
// one-line command the page shows carries it, fetches the program from a
// terminal, which no browser's download checks see, and installs it. The
// installed helper spends that token on a helper token of its own
// (POST /api/helper/register), which it keeps to update itself. Both kinds are
// models.HelperToken, sent in the X-Checkin-Helper header, and believed by
// these routes only: a token copied off a computer fetches the program and
// nothing else.
//
// The page puts the program's sha512 in that command, which installs only a
// download that has it.
//
// The programs are built apart from the server (scripts/build_helper.sh) and
// put in a helpers folder beside it.

// helperTokenHeader carries a print helper token.
const helperTokenHeader = "X-Checkin-Helper"

// helperOS is one kind of computer a helper is built for.
type helperOS struct {
	Key   string
	Label string
	File  string
}

// helperOSes is every kind of computer, in the order the version route lists
// them.
var helperOSes = []helperOS{
	{ Key: "windows" , Label: "Windows" , File: "checkin-windows-amd64.exe" },
	{ Key: "macos-arm64" , Label: "Mac, Apple chip" , File: "checkin-darwin-arm64" },
	{ Key: "macos-intel" , Label: "Mac, Intel chip" , File: "checkin-darwin-amd64" },
	{ Key: "linux" , Label: "Linux" , File: "checkin-linux-amd64" },
}

func findHelperOS( key string ) ( found *helperOS ) {
	for index := range helperOSes {
		if helperOSes[ index ].Key == key { found = &helperOSes[ index ] }
	}
	return
}

// helpersDir is the folder the programs are in: Handlers.HelpersDir when set
// (tests), otherwise "helpers" beside the server program.
func ( handlers *Handlers ) helpersDir() ( dir string ) {
	if handlers.HelpersDir != "" {
		dir = handlers.HelpersDir
		return
	}
	executable , err := os.Executable()
	if err != nil { executable = "." }
	dir = filepath.Join( filepath.Dir( executable ) , "helpers" )
	return
}

// helperProgram reads a helper's program. A missing file is the 503 the page
// words as "not available on this server".
func ( handlers *Handlers ) helperProgram( kind *helperOS ) ( program []byte , err error ) {
	program , read_err := os.ReadFile( filepath.Join( handlers.helpersDir() , kind.File ) )
	if read_err != nil {
		if errors.Is( read_err , fs.ErrNotExist ) {
			err = refuse( fiber.StatusServiceUnavailable , "helper_missing" ).coded( "helper_missing" )
			return
		}
		err = read_err
	}
	return
}

// helperHash is a program's sha512, kept until its size or time changes.
type helperHash struct {
	size int64
	mod  time.Time
	hash string
}

var (
	helperHashes      = map[string]helperHash{}
	helperHashesMutex sync.Mutex
)

// fileHash answers the sha512 of the file at path, in hex, or "" when it is
// not there.
func fileHash( path string ) ( hash string ) {
	info , err := os.Stat( path )
	if err != nil || info.Mode().IsRegular() == false { return }
	helperHashesMutex.Lock()
	cached , ok := helperHashes[ path ]
	helperHashesMutex.Unlock()
	if ok && cached.size == info.Size() && cached.mod.Equal( info.ModTime() ) {
		hash = cached.hash
		return
	}
	file , err := os.Open( path )
	if err != nil { return }
	defer file.Close()
	digest := sha512.New()
	if _ , err = io.Copy( digest , file ); err != nil { return }
	hash = hex.EncodeToString( digest.Sum( nil ) )
	helperHashesMutex.Lock()
	helperHashes[ path ] = helperHash{ size: info.Size() , mod: info.ModTime() , hash: hash }
	helperHashesMutex.Unlock()
	return
}

type helperOSRequest struct {
	OS string `json:"os,omitempty" query:"os" jsonschema_description:"Which computer: windows, macos-arm64, macos-intel or linux."`
}

// checkinOrigin is the address the app is reached at, as scheme://host[:port]
// with no path: server.public_url when set, otherwise what the links the
// server prints start with (config.ServerURL).
func ( handlers *Handlers ) checkinOrigin() ( origin string ) {
	origin = strings.TrimRight( handlers.cfg().URL , "/" )
	return
}

// helperSessionRefusal is the 403 a session that signed itself in through an API key's
// link, or a view, gets: a download is a way in.
func ( handlers *Handlers ) helperSessionRefusal( c fiber.Ctx ) ( refused *refusal ) {
	refused = keyBornRefusal( c )
	return
}

type helperVersionReply struct {
	Version string            `json:"version" jsonschema_description:"The server's build version. A program older than it can update itself."`
	Files   map[string]string `json:"files" jsonschema_description:"sha512 in hex of each program this server has, by os."`
}

// helperVersion is what the program asks to learn whether it is current, and
// the Account screen for the hash its command checks.
//
// @route("GET /api/helper/version", summary="The print helper's current version",
//     tag="Print helper", access=HELPER_TOKEN, use=[handlers.requireHelperToken( true )], errors=(401,),
//     description="The server's version and the sha512 of each program it holds, so a helper can tell "
//         "whether to fetch a new one from /api/helper/binary, and check what came. Needs a print helper "
//         "token in the X-Checkin-Helper header, or an admin's browser session. 401 helper_token_needed: neither.",
// )
func ( handlers *Handlers ) helperVersion( c fiber.Ctx , in *apidoc.None ) ( reply *helperVersionReply , err error ) {
	reply = &helperVersionReply{ Version: handlers.Version , Files: map[string]string{} }
	dir := handlers.helpersDir()
	for _ , kind := range helperOSes {
		if hash := fileHash( filepath.Join( dir , kind.File ) ); hash != "" { reply.Files[ kind.Key ] = hash }
	}
	return
}

// downloadHelperBinary sends the program, to install or to update.
//
// @route("GET /api/helper/binary", summary="The print helper's program",
//     tag="Print helper", access=HELPER_TOKEN, use=[handlers.requireHelperToken( false )],
//     reply_type="application/octet-stream", errors=(400, 401, 503),
//     description="The program for one os, as the Account screen's install command fetches it and a helper "
//         "updating itself does. Needs a print helper token in the X-Checkin-Helper header. "
//         "401 helper_token_needed: none that works. 400 helper_os_unknown: no such os. "
//         "503 helper_missing: this server has no program for it.",
// )
func ( handlers *Handlers ) downloadHelperBinary( c fiber.Ctx , in *helperOSRequest ) ( err error ) {
	kind := findHelperOS( in.OS )
	if kind == nil {
		err = refuse( fiber.StatusBadRequest , "helper_os_unknown" )
		return
	}
	program , err := handlers.helperProgram( kind )
	if err != nil { return }
	c.Set( fiber.HeaderContentType , "application/octet-stream" )
	c.Set( fiber.HeaderCacheControl , "no-store" )
	err = c.Send( program )
	return
}

// helperTokenNeeded is the one answer to a missing, unknown, spent, expired
// or revoked token: telling them apart would help someone guessing.
func helperTokenNeeded() ( refused *refusal ) {
	refused = refuse( fiber.StatusUnauthorized , "this needs a print helper token" ).coded( "helper_token_needed" )
	return
}

// requireHelperToken lets through a request carrying a live print helper
// token in X-Checkin-Helper and, with sessions, an admin's own browser session
// (the Account page, for the hashes its command checks). An API key never
// passes: it is not a session, and the header is not the API key's.
func ( handlers *Handlers ) requireHelperToken( sessions bool ) ( handler fiber.Handler ) {
	handler = func( c fiber.Ctx ) ( err error ) {
		if credential := strings.TrimSpace( c.Get( helperTokenHeader ) ); credential != "" {
			if models.LoadHelperToken( handlers.store( c ) , credential ) == nil {
				err = helperTokenNeeded().send( c )
				return
			}
			err = c.Next()
			return
		}
		actor := security.ActorFrom( c )
		if sessions && actor != nil && actor.Session != nil && actor.APIKey == nil && actor.IsAdmin() && actor.Viewing() == false && actor.KeyBorn() == false {
			err = c.Next()
			return
		}
		err = helperTokenNeeded().send( c )
		return
	}
	return
}

type helperInstallReply struct {
	Token     string    `json:"token" jsonschema_description:"The install token, for the install command's X-Checkin-Helper header and its install argument. Shown once."`
	ExpiresAt time.Time `json:"expires_at" jsonschema_description:"When it stops working. It also stops once a helper has registered with it."`
}

// mintHelperInstall makes the token one install command carries.
//
// @route("POST /api/helper/install", summary="Make a print helper install token",
//     tag="Print helper", access=SESSION_ONLY, role=ADMIN, status=201,
//     description="A token for one install command: it fetches the program, and the installed helper spends "
//         "it once on a helper token of its own (POST /api/helper/register). It works for 15 minutes.",
// )
func ( handlers *Handlers ) mintHelperInstall( c fiber.Ctx , in *apidoc.None ) ( reply *helperInstallReply , err error ) {
	if refused := handlers.helperSessionRefusal( c ); refused != nil {
		err = refused
		return
	}
	credential , token , err := models.MintHelperInstall( handlers.store( c ) , security.UserFrom( c ).ID )
	if err != nil { return }
	handlers.audit( c , logs.KindAdmin , "print helper install token made" , fiber.Map{ "token_id": token.ID } )
	reply = &helperInstallReply{ Token: credential , ExpiresAt: *token.ExpiresAt }
	return
}

type helperRegisterRequest struct {
	Name     string `json:"name,omitempty" jsonschema:"maxLength=200" jsonschema_description:"The computer's name, for the list of helpers."`
	Replaces string `json:"replaces,omitempty" jsonschema:"maxLength=300" jsonschema_description:"The helper token of the copy this install replaces, which is revoked."`
}

type helperRegisterReply struct {
	Token string `json:"token" jsonschema_description:"The helper token, for X-Checkin-Helper on every later request. Shown once."`
}

// registerHelper is the installed helper spending its install token.
// The install token in X-Checkin-Helper is the whole check, made by
// RegisterHelper in the same transaction that spends it.
//
// @route("POST /api/helper/register", summary="Register an installed print helper",
//     tag="Print helper", access=HELPER_TOKEN, errors=(401, 409),
//     description="Spends the install token in the X-Checkin-Helper header, once, on a helper token that works "
//         "until an admin revokes it. 401 helper_token_needed: no install token that works. "
//         "409 helper_limit: the app has 200 helpers; revoke one.",
// )
func ( handlers *Handlers ) registerHelper( c fiber.Ctx , in *helperRegisterRequest ) ( reply *helperRegisterReply , err error ) {
	credential , helper , err := models.RegisterHelper( handlers.store( c ) , strings.TrimSpace( c.Get( helperTokenHeader ) ) , in.Name , in.Replaces )
	switch {
	case errors.Is( err , models.ErrHelperTokenDead ):
		handlers.auditAs( c , logs.Anonymous() , logs.KindAuth , logs.LevelWarn , "print helper install token refused" , nil )
		err = helperTokenNeeded()
		return
	case errors.Is( err , models.ErrHelperLimit ):
		err = refuse( fiber.StatusConflict , err.Error() ).coded( "helper_limit" )
		return
	case err != nil:
		return
	}
	handlers.auditAs( c , logs.Anonymous() , logs.KindAuth , logs.LevelInfo , "print helper registered" , fiber.Map{ "helper_id": helper.ID , "name": helper.Name } )
	reply = &helperRegisterReply{ Token: credential }
	return
}

type helperRow struct {
	ID            string     `json:"id"`
	Name          string     `json:"name"`
	CreatedBy     uint64     `json:"created_by"`
	CreatedByName string     `json:"created_by_name,omitempty" jsonschema_description:"Empty for an admin deleted since."`
	CreatedAt     time.Time  `json:"created_at"`
	LastUsedAt    *time.Time `json:"last_used_at,omitempty"`
	RevokedAt     *time.Time `json:"revoked_at,omitempty"`
}

type helpersReply struct {
	Helpers []helperRow `json:"helpers"`
}

// @route("GET /api/helper/helpers", summary="The installed print helpers",
//     tag="Print helper", access=SESSION_ONLY, role=ADMIN,
//     description="Every helper token, newest first, revoked ones too for 30 days.",
// )
func ( handlers *Handlers ) listHelpers( c fiber.Ctx , in *apidoc.None ) ( reply *helpersReply , err error ) {
	helpers , err := models.ListHelpers( handlers.store( c ) )
	if err != nil { return }
	names , err := handlers.displayNames( c )
	if err != nil { return }
	reply = &helpersReply{ Helpers: []helperRow{} }
	for _ , helper := range helpers {
		reply.Helpers = append( reply.Helpers , helperRow{ ID: helper.ID , Name: helper.Name , CreatedBy: helper.CreatedBy , CreatedByName: names[ helper.CreatedBy ] , CreatedAt: helper.CreatedAt , LastUsedAt: helper.LastUsedAt , RevokedAt: helper.RevokedAt } )
	}
	return
}

type helperPath struct {
	HelperID string `json:"helper_id" path:"helper_id" jsonschema_description:"The helper's id, from GET /api/helper/helpers."`
}

type helperRevokeReply struct {
	Ok bool `json:"ok"`
}

// @route("POST /api/helper/helpers/{helper_id}/revoke", summary="Revoke a print helper",
//     tag="Print helper", access=SESSION_ONLY, role=ADMIN, errors=(404,),
//     description="Its token stops working at once: it no longer updates, until it is installed again.",
// )
func ( handlers *Handlers ) revokeHelper( c fiber.Ctx , in *helperPath ) ( reply *helperRevokeReply , err error ) {
	helper , err := models.RevokeHelper( handlers.store( c ) , in.HelperID )
	if errors.Is( err , db.ErrNotFound ) {
		err = refuse( fiber.StatusNotFound , "no such print helper" )
		return
	}
	if err != nil { return }
	handlers.audit( c , logs.KindAdmin , "print helper revoked" , fiber.Map{ "helper_id": helper.ID , "name": helper.Name } )
	reply = &helperRevokeReply{ Ok: true }
	return
}
