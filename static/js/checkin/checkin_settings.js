// The app's own settings (CheckinSettings in rules.js). An admin changes
// what everyone shares; a computer's own can be changed by whoever uses it.
// Each section is a card that folds away, with a form and a Save of its own.
const CheckinSettingsScreen = CheckinScreens.add( {
  view: "checkin-settings",
  inputs: new Map(),
  // Section -> its card.
  cardOf: new Map(),
  // What the last look for printers answered, and the choice it was about.
  found: null,

  init() {
    Dom.onPress( Dom.get( "checkin-printer-test" ) , () => this.test() );
    this.wireCards();
  },

  // The cards that are on this screen.
  wireCards() {
    Dom.all( '.view[data-view="' + this.view + '"] [data-settings]' ).forEach( ( card ) => {
      this.cardOf.set( card.dataset.settings , card );
      CheckinScreens.rememberOpen( card );
      Dom.onSubmit( card.querySelector( "form" ) , ( event ) => this.save( event , card.dataset.settings ) );
      card.addEventListener( "input" , () => this.changed() );
    } );
  },

  open() {
    if ( !this.editing() ) this.paint();
    this.findPrinters();
  },
  refresh() {
    if ( !this.editing() ) this.paint();
  },

  clear() {
    this.inputs.clear();
    this.lookAt = null;
    this.found = null;
    this.cardOf.forEach( ( card ) => Dom.clear( card.querySelector( "[data-fields]" ) ) );
    this.markUnsaved();
  },

  // ---- the printer ----------------------------------------------------------

  // Offers the printers that the app or the print helper knows, or says that
  // neither prints here. The one chosen keeps its place when the computer
  // renames it: it is found by its model and serial number
  // (server/printing/printers.go).
  // Asking also makes the browser ask its own question, whether the page may
  // reach this computer, here rather than with a family waiting.
  async findPrinters() {
    const state = Dom.get( "checkin-printer-state" );
    const at = this.inputs.get( "printer.printer_name" );
    const asked = at ? at.start : "";
    Dom.text( state , CheckinScreens.text( "printer_looking" ) );
    let answer = null , text;
    try {
      answer = await CheckinPrinter.status( asked );
      text = answer === null ? CheckinScreens.text( "printer_no_helper" ) : CheckinScreens.count( "printer_found" , answer.printers.length );
    } catch ( error ) {
      text = CheckinPrinter.reason( error );
    }
    Dom.text( state , text );
    this.listPrinters( answer ? answer.printers : [] );
    this.found = { asked: asked , answer: answer };
    this.offerPrinters();
  },

  // Puts the printers that were found in the field, unless they were asked for
  // with another choice saved.
  offerPrinters() {
    const at = this.inputs.get( "printer.printer_name" );
    if ( !at || !this.found || !this.found.answer || this.found.asked !== at.start ) return;
    const { answer } = this.found;
    const chosen = at.input.value;
    const pinned = answer.pinned || null;
    // The saved choice keeps its own value, under the name it has now.
    const options = answer.printers.map( ( each ) => this.printerOption( pinned && each.pin === pinned.pin && at.start ? at.start : each.pin , each ) );
    if ( at.start && !pinned ) options.push( this.printerOption( at.start , null ) );
    at.input.replaceChildren( this.printerOption( "" , null ) , ...options );
    at.input.value = chosen;
    if ( at.input.value !== chosen ) at.input.value = at.start;
    this.markUnsaved();
  },

  // Lists what was found: each printer's model, what finds it
  // again after a rename, and the paper loaded in it.
  listPrinters( printers ) {
    const list = Dom.get( "checkin-printer-list" );
    const inches = ( size ) => Math.round( size * 100 ) / 100;
    const paper = ( each ) => ( each.paper || [] ).map( ( one ) => inches( one.width ) + " x " + inches( one.height ) + " in" ).join( ", " );
    list.replaceChildren( ...printers.map( ( each ) => Dom.el( "li" , { text: CheckinScreens.text( "printer_detail" , {
      name: each.name,
      model: each.model || CheckinScreens.text( "printer_unknown_model" ),
      id: each.serial || CheckinScreens.text( "printer_no_id" ),
      paper: paper( each ) || CheckinScreens.text( "printer_paper_unknown" ),
    } ) } ) ) );
    Dom.show( list , printers.length > 0 );
  },

  // An option of the printer list. each: a printer that was found, or null
  // for one it does not see now.
  printerOption( pin , each ) {
    let text = CheckinScreens.text( "printer_none" );
    if ( pin && each ) text = CheckinScreens.text( each.default ? "printer_default" : "printer_named" , { name: each.name , model: each.model || "" } ).replace( " ()" , "" );
    if ( pin && !each ) text = CheckinScreens.text( "printer_missing" , { name: CheckinPrinter.pinName( pin ) } );
    return Dom.el( "option" , { text: text , attrs: { value: pin } } );
  },

  // Prints a tag of nobody, with what the form says now, saved or not.
  async test() {
    const { values } = CheckinScreens;
    const now = { ...values };
    try {
      Object.entries( this.edits() ).forEach( ( [ path , raw ] ) => { now[ path ] = CheckinSettings.read( path , raw ); } );
    } catch ( error ) {
      this.wrong( error );
      return;
    }
    try {
      if ( await CheckinPrinter.print( [ CheckinPrinter.sample() ] , now ) === "printer" ) Dom.toast( CheckinScreens.count( "printed" , 1 ) , "ok" );
    } catch ( error ) {
      App.showError( CheckinPrinter.reason( error ) );
    }
    this.findPrinters();
  },

  // Says what is wrong with a setting, beside it, in its card opened.
  wrong( error ) {
    const at = this.inputs.get( error.path );
    const text = Dom.worded( error ).replace( "{low}" , error.low ).replace( "{high}" , error.high );
    if ( !at ) return App.showError( text );
    this.cardOf.get( this.sectionOf( error.path ) ).open = true;
    Dom.fieldError( at.input.node || at.input , text );
    at.input.focus();
  },

  read( path ) {
    const { input , cards , picture } = this.inputs.get( path );
    if ( picture ) return input.value;
    return cards ? input.querySelector( "input:checked" ).value : input.value;
  },

  sectionOf( path ) { return CheckinSettings.field( path ).section; },

  // What was changed and not saved, in one section or in all of them.
  edits( section ) {
    return Object.fromEntries( Array.from( this.inputs )
      .filter( ( [ path , { input , start } ] ) => ( !section || this.sectionOf( path ) === section ) && !input.disabled && this.read( path ) !== start )
      .map( ( [ path ] ) => [ path , this.read( path ) ] ) );
  },

  editing() { return Object.keys( this.edits() ).length > 0; },

  changed() {
    this.showLook();
    this.markUnsaved();
  },

  // A folded card still says that something in it is not saved.
  markUnsaved() {
    const unsaved = new Set( Object.keys( this.edits() ).map( ( path ) => this.sectionOf( path ) ) );
    this.cardOf.forEach( ( card , section ) => Dom.show( card.querySelector( "[data-unsaved]" ) , unsaved.has( section ) ) );
  },

  // Fills the cards of these sections. The others keep what was typed.
  paint( sections = Array.from( this.cardOf.keys() ) ) {
    const { values , admin } = CheckinScreens;
    sections.forEach( ( section ) => {
      const card = this.cardOf.get( section );
      const fields = CheckinSettings.fields.filter( ( field ) => field.section === section );
      fields.forEach( ( { path } ) => this.inputs.delete( path ) );
      const cells = fields.map( ( field ) => this.field( field , values[ field.path ] , admin ) );
      if ( section === "qr" ) cells.push( this.lookPreview( admin ) );
      Dom.swap( card.querySelector( "[data-fields]" ) , ...cells );
      Dom.show( card.querySelector( "[type=submit]" ) , admin || fields.some( ( { computer } ) => computer ) );
    } );
    if ( sections.includes( "computer" ) && this.found ) {
      if ( this.found.asked === this.inputs.get( "printer.printer_name" ).start ) this.offerPrinters();
      else this.findPrinters();
    }
    this.markUnsaved();
  },

  // ---- how the QR codes look (look.js) --------------------------------------

  // A code as the form has it now, saved or not. It is of nobody.
  lookPreview( admin ) {
    this.lookAt = Dom.el( "div" , { class: "checkin-look" } );
    const reset = CheckinScreens.button( CheckinScreens.text( "look_reset" ) , () => this.resetLook() , { class: "btn-sm" } );
    Dom.show( reset , admin );
    this.showLook();
    return Dom.el( "div" , { class: "col-12" , children: [
      Dom.el( "div" , { class: "form-label" , text: CheckinScreens.text( "look_preview" ) } ),
      Dom.el( "div" , { class: "d-flex flex-wrap align-items-end gap-3" , children: [ this.lookAt , reset ] } ),
      Dom.el( "div" , { class: "form-text" , text: CheckinScreens.text( "look_help" ) } ),
    ] } );
  },

  async showLook() {
    const at = this.lookAt;
    if ( !at ) return;
    const values = Object.fromEntries( Array.from( this.inputs.keys() ).filter( ( path ) => path.startsWith( "qr." ) ).map( ( path ) => [ path , this.read( path ) ] ) );
    const asked = {};
    at._asked = asked;
    const look = await CheckinLook.load( CheckinLook.of( values ) );
    if ( at._asked !== asked ) return;
    const text = CheckinPass.code( { site: CheckinScreens.values[ "site.public_url" ] || "https://example.org" , secret: CheckinScannerTest.SECRET } );
    CheckinPass.paint( at , text , 200 , look );
  },

  // Puts the default look in the form, to be saved. Their own picture stays.
  resetLook() {
    CheckinSettings.fields.filter( ( { path } ) => path.startsWith( "qr." ) && path !== "qr.picture" ).forEach( ( { path , def } ) => {
      const { input , cards } = this.inputs.get( path );
      if ( cards ) input.querySelector( 'input[value="' + def + '"]' ).checked = true;
      else input.value = def;
    } );
    this.changed();
  },

  // A choice as cards: each with its name and, line by line, what it means.
  cards( { path , choices , def } , name , id , help , value , disabled ) {
    const holder = Dom.el( "fieldset" , { class: "checkin-options" , children: choices.map( ( each ) => {
      const radio = Dom.el( "input" , { class: "form-check-input" , attrs: { type: "radio" , name: id , id: id + "-" + each , value: each , "aria-describedby": id + "-" + each + "-means" } } );
      radio.checked = each === value;
      const title = Dom.el( "span" , { class: "checkin-option-name" , children: [ radio , Dom.el( "span" , { text: CheckinScreens.text( "choice_" + name + "_" + each ) } ) ] } );
      if ( each === def ) title.append( Dom.el( "span" , { class: "checkin-pill" , text: CheckinScreens.text( "choice_default" ) } ) );
      const means = CheckinScreens.text( "means_" + name + "_" + each ).trim().split( "\n" );
      return Dom.el( "label" , { class: "checkin-option" , attrs: { for: radio.id } , children: [ title , Dom.el( "span" , { class: "checkin-option-means" , attrs: { id: id + "-" + each + "-means" } , children: means.map( ( line ) => Dom.el( "span" , { text: line } ) ) } ) ] } );
    } ) } );
    holder.prepend( Dom.el( "legend" , { class: "form-label" , text: CheckinScreens.text( "setting_" + name ) } ) , ...( help ? [ Dom.el( "div" , { class: "form-text" , text: help } ) ] : [] ) );
    holder.disabled = disabled;
    this.inputs.set( path , { input: holder , start: value , cards: true } );
    return Dom.el( "div" , { class: "col-12" , children: [ holder ] } );
  },

  // A picture: what is chosen is made small enough for a tag or a QR code, and
  // kept as the address of its own data. "" is none.
  WIDEST: 600,
  picture( { path , widest = this.WIDEST , check } , name , id , help , value , disabled ) {
    const shown = Dom.el( "img" , { class: "checkin-logo" , attrs: { alt: CheckinScreens.text( "shown_" + name ) } } );
    const file = Dom.el( "input" , { class: "form-control" , attrs: { id: id , type: "file" , accept: "image/*" , "aria-describedby": id + "-help" } } );
    const none = CheckinScreens.button( CheckinScreens.text( "remove_" + name ) , () => put( "" ) , { class: "btn-sm" } );
    const at = { input: file , start: value , picture: true };
    // What a file field answers is only its name.
    const held = { value: value };
    at.input = { get value() { return held.value; } , get disabled() { return file.disabled; } , node: file , focus: () => file.focus() };
    const put = ( next ) => {
      held.value = next;
      if ( next ) shown.src = next;
      Dom.show( shown , next !== "" );
      Dom.show( none , next !== "" && !disabled );
      if ( !next ) file.value = "";
      this.changed();
    };
    file.addEventListener( "change" , async () => {
      if ( !file.files.length ) return;
      try {
        put( await this.small( file.files[ 0 ] , widest , check ) );
      } catch ( error ) {
        file.value = "";
        Dom.fieldError( file , I18n.get( "errors.checkin_setting_picture" ) );
      }
    } );
    file.disabled = disabled;
    put( value );
    this.inputs.set( path , at );
    return Dom.el( "div" , { class: "col-12" , children: [
      Dom.el( "label" , { class: "form-label" , text: CheckinScreens.text( "setting_" + name ) , attrs: { for: id } } ),
      Dom.el( "div" , { class: "d-flex flex-wrap align-items-center gap-3" , children: [ shown , file , none ] } ),
      Dom.el( "div" , { class: "form-text" , text: help , attrs: { id: id + "-help" } } ),
    ] } );
  },

  // A PNG no wider or higher than widest, smaller still until it passes check.
  async small( file , widest , check ) {
    const picture = await createImageBitmap( file );
    for ( let most = widest; most >= 100; most = Math.round( most * 0.75 ) ) {
      const scale = Math.min( 1 , most / Math.max( picture.width , picture.height ) );
      const canvas = Dom.el( "canvas" );
      canvas.width = Math.max( 1 , Math.round( picture.width * scale ) );
      canvas.height = Math.max( 1 , Math.round( picture.height * scale ) );
      canvas.getContext( "2d" ).drawImage( picture , 0 , 0 , canvas.width , canvas.height );
      const address = canvas.toDataURL( "image/png" );
      if ( check( address ) ) return address;
    }
    throw CheckinRules.fail( "checkin_setting_picture" );
  },

  // Every time zone this browser knows, those of the United States first. The
  // saved one is there even when the browser lists it under another name.
  zones( id , value ) {
    const option = ( zone , text ) => Dom.el( "option" , { text: text.replaceAll( "_" , " " ) , attrs: { value: zone } } );
    const common = CheckinDays.COMMON_ZONES;
    const known = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf( "timeZone" ) : [];
    const areas = new Map();
    Array.from( new Set( [ ...known , "UTC" , value ] ) ).filter( ( zone ) => !common.includes( zone ) ).sort().forEach( ( zone ) => {
      const at = zone.indexOf( "/" );
      const area = at < 0 ? CheckinScreens.text( "zones_other" ) : zone.slice( 0 , at );
      areas.set( area , [ ...( areas.get( area ) || [] ) , option( zone , zone.slice( at + 1 ) ) ] );
    } );
    const group = ( label , options ) => Dom.el( "optgroup" , { attrs: { label: label } , children: options } );
    return Dom.el( "select" , { class: "form-select" , attrs: { id: id } , children: [
      group( CheckinScreens.text( "zones_common" ) , common.map( ( zone ) => option( zone , CheckinScreens.text( "zone_" + zone.split( "/" )[ 1 ].toLowerCase() ) ) ) ),
      ...Array.from( areas , ( [ area , options ] ) => group( area , options ) ),
    ] } );
  },

  field( field , value , admin ) {
    const { path , kind , computer , low , high , choices } = field;
    const name = path.replaceAll( "." , "_" );
    const id = "checkin-setting-" + name.replaceAll( "_" , "-" );
    const help = CheckinScreens.text( "help_" + name );
    const printer = path === "printer.printer_name";
    const disabled = App.currentUser.role === "viewer" || ( !admin && !computer );
    if ( kind === "picture" ) return this.picture( field , name , id , help , value , disabled );
    if ( field.cards ) return this.cards( field , name , id , help , value , disabled );
    let input;
    if ( field.zones ) input = this.zones( id , value );
    else if ( kind === "choice" ) input = Dom.el( "select" , { class: "form-select" , attrs: { id: id } , children: choices.map( ( each ) => Dom.el( "option" , { text: CheckinScreens.text( "choice_" + name + "_" + each ) , attrs: { value: each } } ) ) } );
    // Filled in by findPrinters, from what the print helper sees.
    else if ( printer ) input = Dom.el( "select" , { class: "form-select" , attrs: { id: id } , children: [ this.printerOption( "" , null ) , ...( value ? [ this.printerOption( value , null ) ] : [] ) ] } );
    else if ( kind === "color" ) input = Dom.el( "input" , { class: "form-control form-control-color" , attrs: { id: id , type: "color" } } );
    else input = Dom.el( "input" , { class: "form-control" , attrs: { id: id , type: kind === "text" ? "text" : "number" , autocomplete: "off" } } );
    input.value = value;
    if ( kind === "int" || kind === "float" ) Object.assign( input , { min: low , max: high , step: kind === "int" ? 1 : "any" } );
    input.disabled = disabled;
    if ( help ) input.setAttribute( "aria-describedby" , id + "-help" );
    this.inputs.set( path , { input: input , start: input.value } );
    const label = Dom.el( "label" , { class: "form-label" , text: CheckinScreens.text( "setting_" + name ) , attrs: { for: id } } );
    return Dom.el( "div" , { class: "col-sm-6 col-lg-12 col-xl-6" , children: [
      label,
      input,
      ...( help ? [ Dom.el( "div" , { class: "form-text" , text: help , attrs: { id: id + "-help" } } ) ] : [] ),
    ] } );
  },

  async save( event , section ) {
    event.preventDefault();
    const { desk } = CheckinScreens;
    const edits = this.edits( section );
    const before = Object.fromEntries( Object.keys( edits ).map( ( path ) => [ path , CheckinScreens.values[ path ] ] ) );
    if ( !Object.keys( edits ).length ) {
      Dom.toast( I18n.get( "ui.unchanged" ) , "ok" );
      return;
    }
    if ( CheckinScreens.desk !== desk ) return;
    const set = async ( values ) => {
      await desk.saveSettings( values );
      if ( CheckinScreens.desk === desk ) this.paint( [ section ] );
    };
    try {
      await Undo.run( { label: CheckinScreens.text( "undo_settings" ) , toast: true , do: () => set( edits ) , undo: () => set( before ) } );
    } catch ( error ) {
      this.wrong( error );
      return;
    }
    Undo.saved( this.cardOf.get( section ) );
  },
} );

// The public website's address and key, on the owner's Settings screen. They
// are sealed records like the settings above, so they show while the app is
// unlocked. The server refuses them from any other admin's browser too.
const CheckinWebsiteScreen = CheckinScreens.add( {
  ...CheckinSettingsScreen,
  view: "settings",
  part: "settings-website",
  owners: true,
  inputs: new Map(),
  cardOf: new Map(),

  init() {
    this.wireCards();
    CheckinScreens.rememberOpen( Dom.get( "website-key-card" ) );
    Dom.onSubmit( Dom.get( "website-key-form" ) , ( event ) => this.saveKey( event ) );
  },

  open() { this.refresh(); },
  refresh() {
    if ( !Checkin.me.is_owner ) return;
    if ( !this.editing() ) this.paint();
    this.paintKey();
  },

  clear() {
    CheckinSettingsScreen.clear.call( this );
    Dom.get( "website-key-private" ).value = "";
  },

  // ---- the website key (phone_code.js) --------------------------------------

  // Whether the app's key is the pair of the public half in config.yaml,
  // which only the server knows. Offline, it says what it can.
  async paintKey() {
    const { desk } = CheckinScreens , key = desk.websiteKey;
    const status = await Api.checkinStatus().catch( () => null );
    if ( CheckinScreens.desk !== desk ) return;
    const config = status ? status.website_key || "" : null;
    const state = config === null ? ( key ? "website_key_unchecked" : "website_key_needed" )
      : config === "" ? ( key ? "website_key_orphan" : "website_key_none" )
      : !key ? "website_key_needed"
      : key.public === config ? "website_key_ok" : "website_key_differs";
    this.configKey = config;
    Dom.text( Dom.get( "website-key-state" ) , CheckinScreens.text( state ) );
    const wanted = config !== null && config !== "" && ( !key || key.public !== config );
    Dom.show( Dom.get( "website-key-form" ) , wanted );
    Dom.show( Dom.get( "website-key-wanted" ) , wanted );
  },

  async saveKey( event ) {
    event.preventDefault();
    const { desk } = CheckinScreens , field = Dom.get( "website-key-private" );
    if ( !this.configKey ) return;
    if ( desk.websiteKey && !await Dom.confirm( CheckinScreens.text( "website_key_confirm" ) ) ) return;
    if ( CheckinScreens.desk !== desk || !await CheckinScreens.save( "" , () => desk.setWebsiteKey( field.value , this.configKey ) ) || CheckinScreens.desk !== desk ) return;
    field.value = "";
    await this.paintKey();
    Dom.toast( CheckinScreens.text( "website_key_saved" ) , "ok" );
  },
} );
