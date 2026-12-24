package upstream

import (
	bytes "bytes"
	context "context"
	json "encoding/json"
	errors "errors"
	fmt "fmt"
	io "io"
	net "net"
	http "net/http"
	netip "net/netip"
	url "net/url"
	strings "strings"
	time "time"

	models "github.com/8529398670/CheckInServer/server/models"
)

const (
	requestTimeout = 45 * time.Second
	// answerMaxBytes is past any page the hosted app sends: it ends one at
	// 8 MiB of records, which base64 makes a third longer.
	answerMaxBytes = 32 << 20
	pageLimit      = 500
)

// Problem is why the hosted app could not be used: a code that language.yaml
// has words for (errors.<code>).
type Problem string

func ( problem Problem ) Error() string { return string( problem ) }

const (
	ErrAddress     Problem = "sync_address_invalid"
	ErrNotHTTPS    Problem = "sync_address_not_https"
	ErrUnreachable Problem = "sync_unreachable"
	ErrKeyRefused  Problem = "sync_key_refused"
	ErrNotAdmin    Problem = "sync_key_not_admin"
	ErrNotTheApp   Problem = "sync_not_the_app"
	ErrOtherKey    Problem = "sync_other_key"
	ErrItself      Problem = "sync_itself"
	ErrNoKey       Problem = "sync_no_key"
	ErrRefused     Problem = "sync_record_refused"
	ErrBusy        Problem = "sync_busy"
	ErrOff         Problem = "sync_off"
)

// Address is raw as sync.address keeps it. The key goes along with every
// request, so plain http is only for this computer and a private network.
func Address( raw string ) ( address string , err error ) {
	address = strings.TrimRight( strings.TrimSpace( raw ) , "/" )
	parsed , parse_err := url.Parse( address )
	if parse_err != nil || ( parsed.Scheme != "http" && parsed.Scheme != "https" ) || parsed.Hostname() == "" || parsed.User != nil || parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" {
		err = ErrAddress
		return
	}
	if parsed.Scheme == "http" && nearby( parsed.Hostname() ) == false { err = ErrNotHTTPS }
	return
}

func nearby( host string ) ( ok bool ) {
	if ip , err := netip.ParseAddr( host ); err == nil { return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() }
	host = strings.ToLower( host )
	return strings.Contains( host , "." ) == false || strings.HasSuffix( host , ".local" ) || strings.HasSuffix( host , ".localhost" )
}

type client struct {
	http    *http.Client
	address string
	token   string
	// key is which encryption key both have to be using, sent along so that a
	// replaced one is noticed before anything is written.
	key string
}

func newClient( address string , token string ) ( result *client ) {
	result = &client{ address: address , token: token , http: &http.Client{
		Timeout: requestTimeout,
		Transport: &http.Transport{
			DialContext:         ( &net.Dialer{ Timeout: 10 * time.Second } ).DialContext,
			TLSHandshakeTimeout: 10 * time.Second,
			MaxIdleConns:        2,
			IdleConnTimeout:     30 * time.Second,
		},
		// A redirect would take the key to an address nobody entered.
		CheckRedirect: func( *http.Request , []*http.Request ) error { return http.ErrUseLastResponse },
	} }
	return
}

func ( client *client ) close() { client.http.CloseIdleConnections() }

// refusal is an answer other than 2xx, with the code the hosted app gave.
type refusal struct {
	status int
	code   string
}

func ( refused *refusal ) Error() string { return fmt.Sprintf( "the hosted app answered %d %s" , refused.status , refused.code ) }

func refusedWith( err error , code string ) bool {
	var refused *refusal
	return errors.As( err , &refused ) && refused.code == code
}

// call sends body, if there is one, and reads the answer into reply.
func ( client *client ) call( ctx context.Context , method string , path string , body any , reply any ) ( err error ) {
	var sent io.Reader
	if body != nil {
		raw , encode_err := json.Marshal( body )
		if encode_err != nil { return encode_err }
		sent = bytes.NewReader( raw )
	}
	request , err := http.NewRequestWithContext( ctx , method , client.address + path , sent )
	if err != nil { return ErrAddress }
	request.Header.Set( "Authorization" , "Bearer " + client.token )
	request.Header.Set( "Accept" , "application/json" )
	request.Header.Set( "User-Agent" , "check-in-server" )
	if client.key != "" { request.Header.Set( "X-Checkin-Key" , client.key ) }
	if body != nil { request.Header.Set( "Content-Type" , "application/json" ) }
	response , err := client.http.Do( request )
	// Switched off meanwhile, or the server is stopping: not a problem to show.
	if ctx.Err() != nil { err = ErrOff }
	if err != nil {
		if errors.Is( err , ErrOff ) == false { err = ErrUnreachable }
		if response != nil { response.Body.Close() }
		return
	}
	defer response.Body.Close()
	raw , read_err := io.ReadAll( io.LimitReader( response.Body , answerMaxBytes + 1 ) )
	switch {
	case ctx.Err() != nil: return ErrOff
	case read_err != nil: return ErrUnreachable
	case len( raw ) > answerMaxBytes: return ErrNotTheApp
	case response.StatusCode == http.StatusUnauthorized: return ErrKeyRefused
	case response.StatusCode == http.StatusTooManyRequests: return ErrBusy
	case response.StatusCode >= 500: return ErrUnreachable
	}
	if response.StatusCode < 200 || response.StatusCode > 299 {
		said := struct{ Error string `json:"error"` }{}
		// A page that is not this app's answer, such as a sign-in page in
		// front of it.
		if json.Unmarshal( raw , &said ) != nil || said.Error == "" { return ErrNotTheApp }
		return &refusal{ response.StatusCode , said.Error }
	}
	if json.Unmarshal( raw , reply ) != nil { err = ErrNotTheApp }
	return
}

type hosted struct {
	Authenticated bool   `json:"authenticated"`
	Role          string `json:"role"`
	Checkin       bool   `json:"checkin_enabled"`
	Links         bool   `json:"checkin_links_enabled"`
}

// about checks that the address is this app and the key an admin's: anyone
// else's may not send deletes on.
func ( client *client ) about( ctx context.Context ) ( me hosted , err error ) {
	err = client.call( ctx , http.MethodGet , "/api/me" , nil , &me )
	var refused *refusal
	switch {
	case errors.As( err , &refused ): err = ErrNotTheApp
	case err != nil: return
	case me.Authenticated == false || me.Checkin == false: err = ErrNotTheApp
	case me.Role != models.RoleAdmin: err = ErrNotAdmin
	}
	return
}

type standing struct {
	Ready bool   `json:"ready"`
	KeyID string `json:"key_id"`
}

func ( client *client ) status( ctx context.Context ) ( reply standing , err error ) {
	err = client.call( ctx , http.MethodGet , "/api/checkin/status" , nil , &reply )
	return
}

func ( client *client ) locks( ctx context.Context ) ( locks map[string]string , err error ) {
	reply := struct{ Collections []struct{ ID string `json:"id"`; Lock string `json:"lock"` } `json:"collections"` }{}
	if err = client.call( ctx , http.MethodGet , "/api/checkin/collections" , nil , &reply ); err != nil { return }
	locks = map[string]string{}
	for _ , row := range reply.Collections {
		if row.Lock != "" { locks[ row.ID ] = row.Lock }
	}
	return
}

func ( client *client ) create( ctx context.Context , locks map[string]string ) ( err error ) {
	reply := struct{}{}
	return client.call( ctx , http.MethodPost , "/api/admin/checkin" , map[string]any{ "locks": locks } , &reply )
}

type changes struct {
	Feed    string              `json:"feed"`
	Changes []models.CheckinDoc `json:"changes"`
	Next    int64               `json:"next_since"`
	More    bool                `json:"more"`
}

func ( client *client ) changes( ctx context.Context , since int64 , limit int ) ( reply changes , err error ) {
	err = client.call( ctx , http.MethodGet , fmt.Sprintf( "/api/checkin/changes?since=%d&limit=%d&include_body=true" , since , limit ) , nil , &reply )
	if err == nil && reply.Feed == "" { err = ErrNotTheApp }
	return
}

type sentOp struct {
	Op         string `json:"op"`
	Collection string `json:"collection"`
	ID         string `json:"id"`
	Body       string `json:"body,omitempty"`
	IfVersion  *int64 `json:"if_version,omitempty"`
}

type sentResult struct {
	Status int                `json:"status"`
	Doc    *models.CheckinDoc `json:"doc"`
	Error  string             `json:"error"`
}

func ( client *client ) batch( ctx context.Context , feed string , ops []models.CheckinOp ) ( results []sentResult , err error ) {
	sent := []sentOp{}
	for _ , op := range ops {
		each := sentOp{ Op: "set" , Collection: op.Collection , ID: op.ID , Body: op.Body , IfVersion: op.IfVersion }
		if op.Delete { each.Op = "delete" }
		sent = append( sent , each )
	}
	reply := struct{ Results []sentResult `json:"results"` }{}
	err = client.call( ctx , http.MethodPost , "/api/checkin/docs/batch" , map[string]any{ "if_feed": feed , "ops": sent } , &reply )
	if err == nil && len( reply.Results ) != len( ops ) { err = ErrNotTheApp }
	results = reply.Results
	return
}
