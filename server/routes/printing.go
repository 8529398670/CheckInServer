package routes

import (
	fiber "github.com/gofiber/fiber/v3"

	printing "github.com/8529398670/CheckInServer/server/printing"
)

// Name tags on the printers of the computer this program runs on. The page
// asks the print helper (cmd/helper) the same two things where there is no
// such computer: static/js/checkin/printer.js.

// RequirePrinting makes /api/printing answer 404 while printing.enabled is off.
func ( handlers *Handlers ) RequirePrinting( c fiber.Ctx ) ( err error ) {
	if handlers.cfg().PrintingEnabled == false || handlers.Printing == nil {
		err = notFound( c , "not found" )
		return
	}
	err = c.Next()
	return
}

type printingStatusRequest struct {
	Pin string `json:"pin,omitempty" query:"pin" jsonschema:"maxLength=4000" jsonschema_description:"A printer's pin from an earlier answer, or its name."`
}

type printingStatusReply struct {
	Version string `json:"version"`
	printing.Status
}

// @route("GET /api/printing/status", summary="The printers of this computer",
//     tag="Printing", access=SESSION_ONLY, feature="printing", errors=(409,),
//     description="409 printer_failed: the system did not list its printers; detail says why.",
// )
func ( handlers *Handlers ) printingStatus( c fiber.Ctx , in *printingStatusRequest ) ( reply *printingStatusReply , err error ) {
	status , err := handlers.Printing.Status( in.Pin )
	if err != nil {
		err = printingRefusal( err )
		return
	}
	reply = &printingStatusReply{ Version: handlers.Version , Status: status }
	return
}

type printingReply struct {
	Printed int `json:"printed"`
}

// @route("POST /api/printing/print", summary="Print name tags",
//     tag="Printing", access=SESSION_ONLY, feature="printing", errors=(400, 409),
//     description="Prints each tag on its own label, on a printer of the computer this program runs on. 400 "
//         "printer_invalid or printer_too_many. 409 printer_unknown: that printer is not connected. 409 "
//         "printer_failed: it did not print; detail says why.",
// )
func ( handlers *Handlers ) printingPrint( c fiber.Ctx , in *printing.Order ) ( reply *printingReply , err error ) {
	printed , err := handlers.Printing.Print( *in )
	if err != nil {
		err = printingRefusal( err )
		return
	}
	reply = &printingReply{ Printed: printed }
	return
}

func printingRefusal( cause error ) ( err error ) {
	refused := printing.RefusalIn( cause )
	status := fiber.StatusConflict
	if refused.Code == printing.CodeInvalid || refused.Code == printing.CodeTooMany { status = fiber.StatusBadRequest }
	err = refuse( status , refused.Code , fiber.Map{ "detail": refused.Detail } )
	return
}
