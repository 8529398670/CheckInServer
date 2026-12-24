// Printing name tags. The app on this computer prints them itself, or the print
// helper (cmd/helper) does for a page that comes from another computer. Without
// either, they open in the browser's own print window (print_page.js).
const CheckinPrinter = {
  // The print helper. Also in the server's security policy and in
  // cmd/helper/serve.go, which answers this site's origin only.
  HELPER: "http://127.0.0.1:28419",
  // Longer than either gives the printer.
  WAIT_MS: 60 * 1000,

  // Whether the app that sent this page prints (/api/me).
  get own() { return Boolean( Checkin.me && Checkin.me.printing_enabled ); },

  // How a label looks on this computer.
  look( values ) {
    return { width: values[ "printer.page_width" ] , height: values[ "printer.page_height" ] , rotation: values[ "printer.rotation" ] , logo: values[ "tag.logo" ] };
  },

  // A visit's tags, as they were first printed: { main , extra , code }.
  tags( record ) {
    return record.tags.map( ( each ) => ( { ...each , code: record.code } ) );
  },

  // One of nobody, to try the printer with.
  sample() {
    return { main: I18n.get( "checkin.print_sample_name" ) , extra: "" , code: CheckinScreens.desk.pickup === "off" ? "" : "CF47" };
  },

  // ---- the app, or the helper -------------------------------------------------

  // Its answer, or null when nothing answers: no helper is installed or
  // running, it is set up for another address, or the browser was told not to
  // reach it. A refusal is an Error with its code.
  async ask( path , body ) {
    let response;
    const ended = new AbortController();
    const timer = window.setTimeout( () => ended.abort() , this.WAIT_MS );
    try {
      const { own } = this;
      const sent = own && body ? { csrf_token: Api.csrfToken , ...body } : body;
      response = await fetch( ( own ? "/api/printing" : this.HELPER ) + path , { signal: ended.signal , credentials: own ? "same-origin" : "omit" , ...( body ? { method: "POST" , headers: { "Content-Type": "application/json" } , body: JSON.stringify( sent ) } : {} ) } );
      const answer = await response.json();
      if ( response.ok ) return answer;
      throw Object.assign( new Error( answer.error ) , { detail: answer.detail } );
    } catch ( error ) {
      // It may have printed after all, so nothing is printed instead.
      if ( ended.signal.aborted ) throw new Error( "printer_slow" );
      if ( response ) throw error;
      return null;
    } finally {
      window.clearTimeout( timer );
    }
  },

  // What printers there are, or null when nothing answers: { printers, pinned },
  // each printer { name, model, default, pin }, and pinned the one the pin
  // names now, or null.
  async status( pin ) {
    return this.ask( "/status" + ( pin ? "?pin=" + encodeURIComponent( pin ) : "" ) );
  },

  // The name a printer had when it was chosen. A pin is base64url JSON
  // (server/printing/printers.go); anything else is a name.
  pinName( pin ) {
    try {
      const held = JSON.parse( new TextDecoder().decode( Uint8Array.from( atob( pin.replaceAll( "-" , "+" ).replaceAll( "_" , "/" ) ) , ( c ) => c.charCodeAt( 0 ) ) ) );
      if ( held && typeof held.n === "string" && held.n ) return held.n;
    } catch ( error ) {
      // A name.
    }
    return pin;
  },

  // ---- printing -------------------------------------------------------------

  // What is sent to be printed or drawn. printer: "" is this computer's default.
  order( tags , values ) {
    return { printer: values[ "printer.printer_name" ] , speed: values[ "printer.speed" ] , ...this.look( values ) , rotation: Number( values[ "printer.rotation" ] ) , tags: tags };
  },

  // Answers "printer" or "browser", whichever it went to. values: the settings.
  async print( tags , values ) {
    if ( values[ "printer.printer_name" ] && await this.ask( "/print" , this.order( tags , values ) ) ) return "printer";
    await CheckinPrintPage.open( tags , this.look( values ) );
    return "browser";
  },

  // Prints a visit's tags, the first time or again, and says how it went. The
  // visit is saved whatever happens here. quiet: only say when it failed, which
  // leaves the offer to undo the check-in on the screen.
  async visit( id , quiet = false ) {
    const { desk , values } = CheckinScreens;
    const visit = desk.index.visit( id );
    if ( !visit ) return;
    const tags = this.tags( visit.data );
    try {
      if ( await this.print( tags , values ) === "printer" && !quiet ) Dom.toast( CheckinScreens.count( "printed" , tags.length ) , "ok" );
    } catch ( error ) {
      if ( CheckinScreens.desk !== desk ) return;
      const text = CheckinScreens.text( "print_failed" , { name: visit.data.name , reason: this.reason( error ) } );
      if ( !await Dom.confirm( text ) || CheckinScreens.desk !== desk ) return;
      CheckinPrintPage.open( tags , this.look( values ) ).catch( ( problem ) => App.showError( Dom.worded( problem ) ) );
    }
  },

  // What went wrong, with what the computer said about it.
  reason( error ) {
    return Dom.worded( error ) + ( error.detail ? " (" + error.detail + ")" : "" );
  },

  button( id , options ) {
    return CheckinScreens.button( CheckinScreens.text( "print_again" ) , () => this.visit( id ) , { icon: "bi-printer" , write: true , ...options } );
  },
};
