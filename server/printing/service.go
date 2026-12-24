// Package printing finds this computer's label printers and prints name tags on
// them: through CUPS on macOS and Linux, and through Windows itself.
//
// The app uses it for the computer it runs on (server/routes/printing.go), and
// the print helper (cmd/helper) for a computer that uses a hosted app.
package printing

import (
	errors "errors"
	log "log"
	slices "slices"
	sync "sync"
	time "time"

	tag "github.com/8529398670/CheckInServer/server/printing/tag"
)

// SendWait is how long printing may take.
const SendWait = 45 * time.Second

const (
	// MaxTags is the most in one order: a mistake must not empty the roll.
	MaxTags = 60
	// Of a label, in inches.
	leastSide = 0.5
	mostSide  = 20
)

// Order is what the page sends to be printed. Nothing in it is a path or a
// command: a page must not choose what runs on the computer.
type Order struct {
	Printer  string    `json:"printer" jsonschema:"maxLength=4000" jsonschema_description:"The printer's pin from the status, or its name."`
	Speed    int       `json:"speed" jsonschema_description:"1 to 20, for a printer that has speeds."`
	Width    float64   `json:"width" jsonschema_description:"The label's, in inches: 0.5 to 20."`
	Height   float64   `json:"height" jsonschema_description:"The label's, in inches: 0.5 to 20."`
	Rotation int       `json:"rotation" jsonschema_description:"How far a tag is turned on the label, counterclockwise: 0, 90, 180 or 270."`
	Logo     string    `json:"logo" jsonschema_description:"A PNG as a data: address, or empty."`
	Tags     []tag.Tag `json:"tags" jsonschema_description:"Up to 60, one on each label."`
}

// Refusal is why nothing was printed: a code language.yaml has words for, and
// what the system said, if anything.
type Refusal struct {
	Code   string
	Detail string
}

func ( refused *Refusal ) Error() ( text string ) {
	text = refused.Code
	if refused.Detail != "" { text += ": " + refused.Detail }
	return
}

// The codes of a Refusal.
const (
	CodeInvalid = "printer_invalid"
	CodeTooMany = "printer_too_many"
	CodeUnknown = "printer_unknown"
	CodeFailed  = "printer_failed"
)

// Status is this computer's printers, and which of them a pin names now.
type Status struct {
	Printers []Printer `json:"printers"`
	Pinned   *Printer  `json:"pinned" jsonschema_description:"The printer the asked pin names now, or null."`
}

// Service prints for one computer. The functions are the system's own; tests
// put others in their place.
type Service struct {
	Printers func() ( []Printer , error )
	Send     func( printer string , speed int , look tag.Look , tags []tag.Tag ) ( on Paper , err error )
	// PaperIn says what is loaded in a printer, for the list. Nil skips it.
	PaperIn func( printer string ) []Paper

	// One order at a time.
	printing sync.Mutex
}

// New is this computer's own printing. It does nothing until it is asked.
func New() ( service *Service ) {
	service = &Service{ Printers: printers , Send: send , PaperIn: paperIn }
	return
}

// Status lists the printers. pin may be empty.
func ( service *Service ) Status( pin string ) ( status Status , err error ) {
	list , err := service.Printers()
	if err != nil {
		err = &Refusal{ CodeFailed , err.Error() }
		return
	}
	status.Printers = append( []Printer{} , service.withPaper( list )... )
	if pin == "" { return }
	if found , ok := pinnedIn( status.Printers , pin ); ok { status.Pinned = &found }
	return
}

// paperWait is how long the list waits for printers to say what paper they
// have. One still asking finishes on its own, and is remembered for printing.
const paperWait = 6 * time.Second

// withPaper adds what paper each printer has, as far as they answer in time.
func ( service *Service ) withPaper( list []Printer ) ( out []Printer ) {
	out = slices.Clone( list )
	if service.PaperIn == nil { return }
	type answered struct {
		at    int
		ready []Paper
	}
	answers := make( chan answered , len( out ) )
	for at , each := range out {
		go func() { answers <- answered{ at , service.PaperIn( each.Name ) } }()
	}
	timer := time.NewTimer( paperWait )
	defer timer.Stop()
	for range out {
		select {
		case got := <-answers: out[ got.at ].Paper = got.ready
		case <-timer.C: return
		}
	}
	return
}

// look checks an order, and answers how its tags look.
func ( asked Order ) look() ( look tag.Look , err error ) {
	// Written so that a number that is none does not pass.
	size := func( inches float64 ) bool { return inches >= leastSide && inches <= mostSide }
	turned := slices.Contains( []int{ 0 , 90 , 180 , 270 } , asked.Rotation )
	logo , failed := tag.ReadLogo( asked.Logo )
	if size( asked.Width ) == false || size( asked.Height ) == false || asked.Speed < 1 || asked.Speed > 20 || turned == false || failed != nil || len( asked.Tags ) == 0 {
		err = &Refusal{ Code: CodeInvalid }
		return
	}
	if len( asked.Tags ) > MaxTags {
		err = &Refusal{ Code: CodeTooMany }
		return
	}
	look = tag.Look{ Width: asked.Width , Height: asked.Height , Rotation: asked.Rotation , Logo: logo }
	return
}

// Print prints an order, or answers a *Refusal. The names on the tags are not
// logged.
func ( service *Service ) Print( asked Order ) ( printed int , err error ) {
	look , err := asked.look()
	if err != nil { return }
	service.printing.Lock()
	defer service.printing.Unlock()
	// The page sends the pin Check-In Settings keeps, which finds the printer
	// under whatever name it has now.
	list , err := service.Printers()
	if err != nil {
		err = &Refusal{ CodeFailed , err.Error() }
		return
	}
	found , known := pinnedIn( list , asked.Printer )
	if known == false {
		err = &Refusal{ CodeUnknown , readPin( asked.Printer ).Name }
		return
	}
	on , err := service.Send( found.Name , asked.Speed , look , asked.Tags )
	if err != nil {
		err = &Refusal{ CodeFailed , err.Error() }
		return
	}
	printed = len( asked.Tags )
	log.Printf( "[printing] printed %d on %q, paper %gx%g" , printed , found.Name , on.Width , on.Height )
	return
}

// RefusalIn is the *Refusal in err, or one that carries it.
func RefusalIn( err error ) ( refused *Refusal ) {
	if errors.As( err , &refused ) == false { refused = &Refusal{ CodeFailed , err.Error() } }
	return
}
