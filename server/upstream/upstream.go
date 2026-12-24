// Package upstream syncs this app with the hosted one: what changed here is
// sent, and what changed there is brought in. models/upstream.go keeps how far
// the two agree. While sync.enabled is off, or has no
// address yet, nothing here contacts anything.
//
// The records are sealed in the browser. Both apps hold the same ciphertext
// under the same keys, and neither can open it, so a record changed in both
// places waits for an unlocked browser to merge it.
package upstream

import (
	context "context"
	json "encoding/json"
	errors "errors"
	fmt "fmt"
	http "net/http"
	sync "sync"
	time "time"

	config "github.com/8529398670/CheckInServer/server/config"
	db "github.com/8529398670/CheckInServer/server/db"
	models "github.com/8529398670/CheckInServer/server/models"
)

const (
	JobName     = "sync"
	JobInterval = time.Minute
	// Topic is what open pages hear when how the sync stands has changed.
	Topic = "sync"

	batchOps = 100
	// batchBytes keeps a batch under the smallest server.body_limit_bytes
	// anyone runs, 1 MiB. One record alone may be larger than this.
	batchBytes = 600 << 10
	// roundsMax ends a run that keeps meeting new changes. The next one goes on.
	roundsMax = 8
)

// Syncer is the sync with the hosted app. A nil *Syncer does nothing.
type Syncer struct {
	store    *db.Store
	settings *config.Holder
	// Tell nudges open pages, and Nudge asks for a run now rather than at the
	// next interval. main.go sets both.
	Tell  func( topic string )
	Nudge func()

	// running is held through a run, so the job and a page asking for the
	// links never sync at the same time.
	running sync.Mutex
	lock    sync.Mutex
	stop    context.CancelFunc
}

func New( store *db.Store , settings *config.Holder ) ( syncer *Syncer ) {
	syncer = &Syncer{ store: store , settings: settings , Tell: func( string ) {} , Nudge: func() {} }
	settings.OnChange( func( old *config.Config , next *config.Config ) {
		if old.Sync == next.Sync { return }
		// Off means off now, not once the request under way has ended.
		syncer.lock.Lock()
		if syncer.stop != nil { syncer.stop() }
		syncer.lock.Unlock()
		syncer.Tell( Topic )
		// In its own goroutine: this one holds the settings.
		if next.Sync.Enabled { go syncer.Nudge() }
	} )
	return
}

// Changed is for whoever saved a record here.
func ( syncer *Syncer ) Changed() {
	if syncer == nil || syncer.settings.Get().Sync.Enabled == false { return }
	syncer.Nudge()
}

// Check tries an address and key before they are saved.
func Check( ctx context.Context , address string , token string ) ( err error ) {
	hosted := newClient( address , token )
	defer hosted.close()
	_ , err = hosted.about( ctx )
	return
}

// Run is the job.
func ( syncer *Syncer ) Run() ( note string , err error ) {
	if syncer.settings.Get().Sync.Enabled == false {
		note = "offline mode"
		return
	}
	// On, as a new install is, with nowhere to sync to yet: not a problem.
	if syncer.settings.Get().Sync.Address == "" {
		note = "not connected to a hosted app yet"
		return
	}
	syncer.running.Lock()
	defer syncer.running.Unlock()
	note , err = syncer.withHosted( func( ctx context.Context , run *run ) error { return run.sync( ctx ) } )
	// No internet for a while is not a failed job every minute. The Sync screen
	// has it, and the next run tries again.
	if problem := Problem( "" ); errors.As( err , &problem ) { note , err = note + ", " + problem.Error() , nil }
	return
}

type run struct {
	syncer   *Syncer
	client   *client
	sent     int
	received int
}

// withHosted runs work with the hosted app, and keeps how it went for the Sync
// screen.
func ( syncer *Syncer ) withHosted( work func( ctx context.Context , run *run ) error ) ( note string , err error ) {
	ctx , cancel := context.WithCancel( context.Background() )
	defer cancel()
	syncer.lock.Lock()
	syncer.stop = cancel
	syncer.lock.Unlock()
	// Read after stop is in place: a change from here on ends the run.
	cfg := syncer.settings.Get()
	if cfg.Sync.Enabled == false { return "offline mode" , ErrOff }
	before , err := models.GetUpstream( syncer.store )
	if err != nil { return }
	each := &run{ syncer: syncer }
	err = func() ( work_err error ) {
		if before.Token == "" || before.URL != cfg.Sync.Address { return ErrNoKey }
		token , work_err := before.Open( syncer.store )
		if work_err != nil { return }
		each.client = newClient( before.URL , token )
		defer each.client.close()
		me , work_err := each.client.about( ctx )
		if work_err != nil { return }
		if me.Links != before.Links {
			if work_err = models.ChangeUpstream( syncer.store , func( upstream *models.Upstream ) { upstream.Links = me.Links } ); work_err != nil { return }
		}
		return work( ctx , each )
	}()
	if each.received > 0 { syncer.Tell( "checkin" ) }
	note = fmt.Sprintf( "sent %d, received %d" , each.sent , each.received )
	// Switched off half way: what was done stays done, and that is all.
	if errors.Is( err , ErrOff ) { return note , nil }
	problem := ""
	if err != nil {
		problem = "sync_failed"
		var known Problem
		if errors.As( err , &known ) { problem = string( known ) }
	}
	save_err := models.ChangeUpstream( syncer.store , func( upstream *models.Upstream ) {
		upstream.Problem = problem
		if err == nil {
			now := time.Now().UTC()
			upstream.LastSync = &now
		}
	} )
	err = errors.Join( err , save_err )
	if each.sent > 0 || each.received > 0 || problem != before.Problem || before.LastSync == nil { syncer.Tell( Topic ) }
	return
}

func ( run *run ) sync( ctx context.Context ) ( err error ) {
	ready , err := run.sameKeys( ctx )
	if err != nil || ready == false { return }
	refused := false
	for round := 0; round < roundsMax; round++ {
		if err = run.pull( ctx ); err != nil { return }
		again := false
		if again , refused , err = run.push( ctx ); err != nil { return }
		if again == false { break }
	}
	if refused { err = ErrRefused }
	return
}

// sameKeys: both sides have to seal with the same encryption key. One that was
// never set up takes the other's. ready is false while neither is.
func ( run *run ) sameKeys( ctx context.Context ) ( ready bool , err error ) {
	there , err := run.client.status( ctx )
	if err != nil { return }
	here , here_err := models.GetCheckinState( run.syncer.store )
	missing := errors.Is( here_err , models.ErrCheckinNotSetUp )
	switch {
	case here_err != nil && missing == false:
		err = here_err
		return
	case missing && there.Ready == false:
		return
	case missing:
		locks , locks_err := run.client.locks( ctx )
		if locks_err != nil { return false , locks_err }
		if here , err = models.CreateCheckin( run.syncer.store , locks ); err != nil { return }
		run.received++
	case there.Ready == false:
		if err = run.client.create( ctx , here.Locks ); err != nil { return }
	case there.KeyID != here.KeyID:
		err = ErrOtherKey
		return
	default:
		// The same key, but the collections were set up apart from each other.
		locks , locks_err := run.client.locks( ctx )
		if locks_err != nil { return false , locks_err }
		for id , lock := range here.Locks {
			if locks[ id ] != lock { return false , ErrOtherKey }
		}
	}
	run.client.key = here.KeyID
	ready = true
	return
}

func ( run *run ) pull( ctx context.Context ) ( err error ) {
	store := run.syncer.store
	restarted := false
	for {
		upstream , get_err := models.GetUpstream( store )
		if get_err != nil { return get_err }
		page , page_err := run.client.changes( ctx , upstream.Since , pageLimit )
		expired := refusedWith( page_err , models.ErrCheckinSyncExpired.Error() )
		if page_err != nil && expired == false { return run.worded( page_err ) }
		if expired {
			// Its changes since can no longer be told. Which feed it is now is in
			// any page from the start.
			if page , err = run.client.changes( ctx , 0 , 1 ); err != nil { return run.worded( err ) }
		}
		if expired || page.Feed != upstream.Feed {
			if restarted { return ErrUnreachable }
			restarted = true
			here , here_err := models.GetCheckinState( store )
			if here_err != nil { return here_err }
			if here.Feed == page.Feed { return ErrItself }
			if err = models.StartUpstream( store , page.Feed ); err != nil { return }
			continue
		}
		changed , take_err := models.TakeUpstream( store , page.Feed , page.Changes , page.Next , page.More )
		if take_err != nil { return take_err }
		run.received += changed
		if page.More == false { return }
	}
}

// push sends what the hosted app has not heard of. again: it had a change this
// app did not know of, so that has to come in first. refused: it would not take
// some records, which are tried again at the next run.
func ( run *run ) push( ctx context.Context ) ( again bool , refused bool , err error ) {
	store := run.syncer.store
	upstream , err := models.GetUpstream( store )
	if err != nil { return }
	after := upstream.Pushed
	for more := true; more; {
		ops , docs , next , page_more , owed_err := models.UpstreamOwed( store , after , batchOps , batchBytes )
		if owed_err != nil { return again , refused , owed_err }
		more = page_more
		if len( ops ) > 0 {
			results , batch_err := run.client.batch( ctx , upstream.Feed , ops )
			if refusedWith( batch_err , models.ErrCheckinFeedChanged.Error() ) { return true , refused , nil }
			if batch_err != nil { return again , refused , run.worded( batch_err ) }
			sent := []models.UpstreamSent{}
			for index , result := range results {
				switch {
				case result.Status == http.StatusOK && result.Doc != nil:
					sent = append( sent , models.UpstreamSent{ Doc: docs[ index ] , Version: result.Doc.Version , At: result.Doc.UpdatedAt } )
				case result.Status == http.StatusNotFound && ops[ index ].Delete:
					// Gone there already.
					sent = append( sent , models.UpstreamSent{ Doc: docs[ index ] , At: docs[ index ].UpdatedAt } )
				case result.Status == http.StatusConflict:
					again = true
				default:
					refused = true
				}
			}
			if err = models.SentUpstream( store , sent ); err != nil { return }
			run.sent += len( sent )
		}
		after = next
		// Everything up to the first one it did not take is done with.
		if again || refused { continue }
		if err = models.ChangeUpstream( store , func( now *models.Upstream ) { now.Pushed = after } ); err != nil { return }
	}
	return
}

// worded: the hosted app's key was replaced between two requests.
func ( run *run ) worded( cause error ) ( err error ) {
	err = cause
	if refusedWith( cause , "checkin_key_replaced" ) || refusedWith( cause , models.ErrCheckinStaleKey.Error() ) || refusedWith( cause , models.ErrCheckinNotSetUp.Error() ) { err = ErrOtherKey }
	return
}

// Links is the hosted app's answer to GET /api/checkin/links: families' private
// links, for a computer whose own website is the hosted one. Everything the
// hosted app has is brought in after the list was read, so a family with a link
// in it is surely among the records here.
func ( syncer *Syncer ) Links() ( reply json.RawMessage , err error ) {
	syncer.running.Lock()
	defer syncer.running.Unlock()
	_ , err = syncer.withHosted( func( ctx context.Context , run *run ) ( work_err error ) {
		if work_err = run.client.call( ctx , http.MethodGet , "/api/checkin/links" , nil , &reply ); work_err != nil { return }
		return run.sync( ctx )
	} )
	if err == nil && reply == nil { err = ErrOff }
	return
}

// PutLinks sends what POST /api/checkin/links was asked on to the hosted app.
func ( syncer *Syncer ) PutLinks( body any ) ( err error ) {
	syncer.running.Lock()
	defer syncer.running.Unlock()
	done := false
	_ , err = syncer.withHosted( func( ctx context.Context , run *run ) ( work_err error ) {
		reply := struct{}{}
		work_err = run.client.call( ctx , http.MethodPost , "/api/checkin/links" , body , &reply )
		done = work_err == nil
		return
	} )
	if err == nil && done == false { err = ErrOff }
	return
}
