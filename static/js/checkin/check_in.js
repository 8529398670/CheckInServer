// The check-in screen: scan or type, tick who is here, and check them in. A scan
// checks in every child and prints at once. Someone new is registered right
// here, so the desk never leaves the screen with people waiting.
const CheckinCheckIn = CheckinScreens.add( {
  view: "check-in",
  // A scanner types at least this many letters in this time.
  SCAN_KEYS: 4,
  SCAN_MS: 150,
  // The family on the screen, as desk.family gave it.
  at: null,
  // The ids of its children that are not here.
  absent: new Set(),
  form: null,
  // The visit the line under the search box is about.
  told: "",
  // What a family's phone says is different (desk.readCode), while they are on
  // the screen, or while a new family's form is.
  code: null,
  // The fields of it that the volunteer unticked.
  unticked: new Set(),

  init() {
    this.lookup = Dom.get( "check-in-lookup" );
    Dom.typed( this.lookup , () => this.onPause() , 220 );
    this.keys = 0;
    this.lookup.addEventListener( "keydown" , ( event ) => this.onKey( event ) );
    document.addEventListener( "keydown" , ( event ) => this.onStray( event ) );
    Dom.get( "check-in-clear" ).addEventListener( "click" , () => this.reset() );
    Dom.get( "check-in-new" ).addEventListener( "click" , () => this.openForm() );
    Dom.onPress( Dom.get( "check-in-create" ) , () => this.create() );
    Dom.get( "check-in-cancel" ).addEventListener( "click" , () => {
      this.closeForm();
      // Whoever was there before the form opened.
      Dom.show( Dom.get( "check-in-panel" ) , this.at !== null );
      this.lookup.focus();
    } );
    Dom.onPress( Dom.get( "check-in-button" ) , () => this.checkIn( false ) );
    Dom.get( "check-in-edit" ).addEventListener( "click" , () => CheckinScreens.go( "families" , { family: this.at.id , back: "check-in" } ) );
    CheckinPass.toggle( Dom.get( "check-in-pass-button" ) , Dom.get( "check-in-pass" ) , () => CheckinScreens.desk.pass( this.at.id ) );
  },

  open( { family } ) {
    this.dropUndone();
    if ( family && !( this.at && this.at.id === family ) ) this.load( family );
    else if ( !family && this.at ) this.reset();
    if ( !this.at && !this.form ) this.lookup.focus( { preventScroll: true } );
  },

  // Who was unticked stays unticked.
  refresh() {
    this.dropUndone();
    if ( !this.at ) return;
    try {
      this.at = CheckinScreens.desk.family( this.at.id );
    } catch ( error ) {
      this.reset();
      App.showError( Dom.worded( error ) );
      return;
    }
    this.takeWaiting();
    this.paintFamily();
  },

  // "Checked in" does not stay up once that check-in is undone.
  dropUndone() {
    if ( this.told && !CheckinScreens.desk.index.visit( this.told ) ) this.hideFlash();
  },

  // What the family changed on the website, unless a code from their phone is
  // being answered.
  takeWaiting() {
    if ( this.code && !this.code.link ) return;
    const next = CheckinScreens.desk.waitingEdit( this.at.id );
    if ( ( next && next.edit ) !== ( this.code && this.code.edit ) ) this.unticked.clear();
    this.code = next;
  },

  clear() {
    this.reset( false );
    this.closeForm();
  },

  editing() { return this.form !== null || ( this.at !== null && ( this.absent.size > 0 || !Dom.get( "check-in-change" ).hidden ) ); },

  // Empty and ready for the next scan.
  reset( ready = true ) {
    this.at = null;
    this.code = null;
    this.absent.clear();
    this.lookup.value = "";
    this.keys = 0;
    Dom.show( Dom.get( "check-in-panel" ) , false );
    [ "check-in-results" , "check-in-who" , "check-in-choice" , "check-in-children" , "check-in-pickup" , "check-in-tags" , "check-in-wait-text" , "check-in-change" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
    Dom.show( Dom.get( "check-in-change" ) , false );
    this.hideFlash();
    CheckinPass.hide( Dom.get( "check-in-pass-button" ) , Dom.get( "check-in-pass" ) );
    if ( !ready ) return;
    if ( Nav.current() === this.view ) CheckinScreens.mark( null );
    this.closeForm();
    this.lookup.focus();
  },

  // printed: a visit whose tags can be printed again from here.
  flash( text , bad , printed = "" ) {
    this.told = printed;
    const line = Dom.get( "check-in-flash" );
    line.className = "alert " + ( bad ? "alert-warning" : "alert-success" );
    Dom.text( Dom.get( "check-in-flash-text" ) , text );
    Dom.swap( Dom.get( "check-in-flash-print" ) , printed && CheckinPrinter.button( printed , { class: "btn-sm ms-2" } ) );
    Dom.show( line , true );
  },

  hideFlash() {
    this.told = "";
    Dom.show( Dom.get( "check-in-flash" ) , false );
    [ "check-in-flash-text" , "check-in-flash-print" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
  },

  // ---- finding someone ------------------------------------------------------

  // Whether what is in the search box was typed by a scanner.
  get scanned() { return this.keys >= this.SCAN_KEYS && this.keysLast - this.keysAt < this.SCAN_MS; },

  // Typing stopped. A name is looked for as it is typed; a long number is a
  // card, from a scanner that does not press Enter.
  onPause() {
    const text = this.lookup.value.trim();
    if ( !CheckinScreens.desk ) return;
    const { scanned } = this;
    this.keys = 0;
    if ( text.length < 2 ) {
      Dom.clear( Dom.get( "check-in-results" ) );
      return;
    }
    // A code still being typed does not read yet, and is left for Enter.
    if ( PhoneCode.is( text ) ) return this.fromCode( text , true );
    const barcode = CheckinPass.barcode( text ) , link = CheckinPass.secret( text );
    if ( link ) return this.byLink( link );
    if ( barcode ) return this.byBarcode( barcode , true );
    if ( PhoneCode.started( text ) || /^https?:/i.test( text ) ) return;
    if ( /^\d{6,}$/.test( text ) ) return this.byBarcode( text , scanned );
    if ( /^\d+$/.test( text ) ) return;
    this.byName( text , false );
  },

  onKey( event ) {
    if ( event.key.length === 1 ) {
      if ( this.keys === 0 ) this.keysAt = Date.now();
      this.keys += 1;
      this.keysLast = Date.now();
    }
    if ( event.key !== "Enter" || event.isComposing ) return;
    event.preventDefault();
    const { scanned } = this;
    this.keys = 0;
    const text = this.lookup.value.trim();
    if ( !text ) return;
    if ( PhoneCode.started( text ) && text.includes( "-" ) ) return this.fromCode( text , false );
    const barcode = CheckinPass.barcode( text ) , link = CheckinPass.secret( text );
    if ( link ) return this.byLink( link );
    if ( barcode ) return this.byBarcode( barcode , true );
    if ( scanned || /^\d+$/.test( text ) || CheckinScreens.desk.index.byBarcode( text ).length ) return this.byBarcode( text , true );
    this.byName( text , true );
  },

  // The next card is scanned while some button has the focus. Its Enter would
  // press that button, so the scan goes to the search box from its first letter.
  onStray( event ) {
    if ( event.key.length !== 1 || !/[\p{L}\p{N}]/u.test( event.key ) || event.ctrlKey || event.metaKey || event.altKey ) return;
    if ( Nav.current() !== this.view || !CheckinScreens.desk || this.form || document.querySelector( ".modal.show" ) ) return;
    if ( event.target.closest && event.target.closest( "input, select, textarea" ) ) return;
    this.lookup.value = "";
    this.lookup.focus();
    // Its keydown is over: onKey never sees this first letter.
    this.keys = 1;
    this.keysAt = this.keysLast = Date.now();
  },

  // The family's own link, on their phone.
  byLink( secret ) {
    const family = CheckinScreens.desk.byLink( secret );
    if ( family ) return this.arrive( family.id );
    this.reset();
    this.flash( CheckinScreens.text( "link_nobody" ) , true );
  },

  // now: check them in at once.
  byBarcode( code , now ) {
    const { index } = CheckinScreens.desk;
    const holders = index.byBarcode( code );
    if ( holders.length === 1 ) return now ? this.arrive( holders[ 0 ].id ) : this.load( holders[ 0 ].id );
    if ( holders.length ) return this.results( holders.map( ( family ) => index.summary( family ) ) , CheckinScreens.text( "shared_pick" ) );
    this.byName( code , true );
  },

  // A family that was scanned. Something their phone says is different waits for
  // an answer first, and so does a family without children.
  arrive( id ) {
    this.load( id );
    if ( !this.at || !this.at.record.children.length || !Dom.get( "check-in-change" ).hidden || App.currentUser.role === "viewer" ) return;
    this.checkIn( false );
  },

  // pick: load the only one found.
  byName( text , pick ) {
    const found = CheckinScreens.desk.search( text , 12 );
    if ( pick && found.length === 1 ) return this.load( found[ 0 ].id );
    this.results( found );
  },

  // code: goes along to whoever is picked.
  results( found , note , code = null ) {
    const holder = Dom.get( "check-in-results" );
    if ( !found.length ) {
      holder.replaceChildren( CheckinScreens.empty( CheckinScreens.text( "no_match" ) ) );
      return;
    }
    holder.replaceChildren( ...( note ? [ Dom.el( "p" , { text: note } ) ] : [] ) , Dom.el( "div" , { class: "list-group" , children: found.map( ( each ) => CheckinScreens.pick( each.name , each.children , () => this.load( each.id , code ) ) ) } ) );
  },

  // ---- someone new ----------------------------------------------------------

  openForm( record ) {
    if ( !this.form || record ) {
      this.form = new FamilyForm( Dom.get( "check-in-form" ) );
      if ( record ) this.form.fill( record );
    }
    Dom.clear( Dom.get( "check-in-results" ) );
    Dom.show( Dom.get( "check-in-panel" ) , false );
    Dom.show( Dom.get( "check-in-new-panel" ) , true );
    Dom.reveal( Dom.get( "check-in-new-panel" ) );
    this.form.focus();
  },

  closeForm() {
    if ( this.form ) this.code = null;
    this.form = null;
    Dom.show( Dom.get( "check-in-new-panel" ) , false );
    Dom.clear( Dom.get( "check-in-form" ) );
  },

  // The code on a family's phone: a sign-up fills the form, for the volunteer to
  // check with them, and changes come up beside the family. quiet: it may only
  // be half typed.
  async fromCode( text , quiet ) {
    const { desk } = CheckinScreens;
    let code;
    try {
      code = await desk.readCode( text );
    } catch ( error ) {
      if ( !quiet ) this.flash( Dom.worded( error ) , true );
      return;
    }
    // Locked meanwhile, or the pause and Enter both read it.
    if ( CheckinScreens.desk !== desk || this.lookup.value.trim() !== text ) return;
    if ( code.barcode ) {
      const { index } = desk;
      const holders = index.byBarcode( code.barcode );
      if ( holders.length === 1 ) return this.load( holders[ 0 ].id , code );
      this.reset();
      if ( holders.length ) this.results( holders.map( ( family ) => index.summary( family ) ) , CheckinScreens.text( "shared_pick" ) , code );
      else this.flash( CheckinScreens.text( "change_nobody" , { barcode: code.barcode } ) , true );
      return;
    }
    const known = desk.signedUp( code );
    if ( known ) return this.load( known.id , code );
    this.reset();
    const record = PhoneCode.record( { ...PhoneCode.sheet( {} ) , ...code.sheet } );
    this.openForm( record );
    this.code = code;
    this.flash( CheckinScreens.text( "code_filled" , { name: CheckinRules.name( record ) } ) );
  },

  async create() {
    const { desk } = CheckinScreens;
    if ( !this.form.valid() ) return;
    const entered = this.form.read();
    // Their phone keeps showing this code, which finds them from now on.
    if ( this.code && this.code.sign_up ) Object.assign( entered , { sign_up: this.code.sign_up , phone_edits: [ this.code.edit ] } );
    const id = DocsCrypto.newId();
    if ( !await CheckinScreens.save( "undo_add" , () => desk.register( entered , id ) , CheckinScreens.admin ? () => desk.remove( id ) : null ) ) return;
    if ( CheckinScreens.desk !== desk ) return;
    this.closeForm();
    this.load( id );
    if ( this.at ) this.flash( CheckinScreens.text( "created" , { name: this.at.name } ) );
  },

  // ---- the family on the screen ---------------------------------------------

  // code: what their phone says is different.
  load( id , code = null ) {
    let found;
    try {
      found = CheckinScreens.desk.family( id );
    } catch ( error ) {
      this.reset();
      App.showError( Dom.worded( error ) );
      return;
    }
    this.reset();
    CheckinScreens.mark( { family: found.id } );
    this.at = found;
    this.code = code;
    this.unticked.clear();
    this.takeWaiting();
    Dom.show( Dom.get( "check-in-panel" ) , true );
    this.paintFamily();
    Dom.reveal( Dom.get( "check-in-panel" ) );
    Dom.get( "check-in-button" ).focus( { preventScroll: true } );
  },

  paintFamily() {
    const { name , record , last , visits } = this.at;
    Dom.text( Dom.get( "check-in-who" ) , name );
    const latest = visits[ visits.length - 1 ];
    const today = latest && latest.day === CheckinScreens.desk.today();
    this.paintWait( today ? CheckinScreens.text( "here_today" , { time: last.time } ) : "" , today && CheckinPrinter.button( latest.id , { class: "btn-sm" } ) );
    this.paintChange();
    this.paintChildren();
    const people = record.pickup.map( ( each ) => [ each.name , each.phone_number ].filter( Boolean ).join( ", " ) );
    Dom.swap( Dom.get( "check-in-pickup" ) , ...people.map( ( text ) => Dom.el( "li" , { text: text } ) ) );
    Dom.show( Dom.get( "check-in-pickup-part" ) , people.length > 0 );
  },

  // What is said under the buttons, and what can be done about it.
  paintWait( text , ...choices ) {
    Dom.text( Dom.get( "check-in-wait-text" ) , text );
    Dom.swap( Dom.get( "check-in-choice" ) , ...choices );
  },

  // ---- the children -----------------------------------------------------------

  // Only for this visit: none of it changes the family's record.
  paintChildren() {
    const { children } = this.at.record;
    const today = CheckinScreens.desk.today();
    Dom.swap( Dom.get( "check-in-children" ) , ...( children.length ? children.map( ( child ) => {
      const input = Dom.el( "input" , { class: "form-check-input" , attrs: { type: "checkbox" , value: child.id } , on: { change: () => {
        this.absent[ input.checked ? "delete" : "add" ]( child.id );
        this.paintTags();
      } } } );
      input.checked = !this.absent.has( child.id );
      const age = CheckinRules.age( child , today );
      return Dom.el( "label" , { class: "checkin-child" , children: [
        input,
        Dom.el( "span" , { class: "checkin-child-name" , text: CheckinRules.full( child ) } ),
        ...( age >= 0 ? [ Dom.el( "span" , { class: "small text-body-secondary" , text: CheckinScreens.count( "years_old" , age ) } ) ] : [] ),
        ...( child.notes ? [ Dom.el( "span" , { class: "checkin-child-notes" , text: child.notes } ) ] : [] ),
      ] } );
    } ) : [ CheckinScreens.empty( CheckinScreens.text( "no_children" ) ) ] ) );
    this.paintTags();
  },

  get here() { return this.at.record.children.filter( ( child ) => !this.absent.has( child.id ) ); },

  // The tags as they will print. The code is only made when they are checked in.
  async paintTags() {
    const { at , here } = this;
    Dom.get( "check-in-button" ).disabled = !here.length;
    await CheckinTag.ready();
    if ( this.at !== at || !CheckinScreens.desk ) return;
    const look = CheckinPrinter.look( CheckinScreens.values );
    const code = CheckinScreens.desk.pickup === "off" ? "" : "\u2013".repeat( CheckinRules.CODE_SIZE );
    Dom.swap( Dom.get( "check-in-tags" ) , ...( this.here.length ? CheckinRules.tags( at.record , this.here ).map( ( tag ) => CheckinTag.preview( { ...tag , code: code } , look ) ) : [] ) );
  },

  // ---- changes from their phone ----------------------------------------------

  // One value of a sheet, as words.
  worded( path , value ) {
    const line = ( parts ) => parts.filter( Boolean ).join( ", " );
    if ( path === "pickup" ) return value.map( ( each ) => line( [ each.name , each.phone_number ] ) ).join( "\n" );
    if ( path !== "children" ) return String( value || "" );
    return value.map( ( each ) => line( [
      CheckinRules.full( each ) , CheckinDays.valid( each.birth_date ) ? CheckinDays.label( each.birth_date ) : each.age >= 0 && CheckinScreens.count( "years_old" , each.age ),
      each.sex && CheckinScreens.text( each.sex ).toLowerCase() , each.notes,
    ] ) ).join( "\n" );
  },

  paintChange() {
    const box = Dom.get( "check-in-change" );
    const { desk } = CheckinScreens;
    const family = desk.index.family( this.at.id );
    const changes = this.code && family.readable !== false ? desk.phoneChanges( family.id , this.code ) : {};
    const paths = PhoneCode.paths().filter( ( path ) => path in changes );
    Dom.show( box , paths.length > 0 );
    if ( !paths.length ) return Dom.clear( box );
    const now = PhoneCode.sheet( family.data );
    const ticks = new Map();
    const label = ( path ) => CheckinScreens.text( "change_" + path.replaceAll( "." , "_" ) );
    const accept = CheckinScreens.button( CheckinScreens.text( "change_accept" ) , () => this.answer( paths.filter( ( path ) => !this.unticked.has( path ) ) ) , { tone: "success" , write: true } );
    const told = () => {
      ticks.forEach( ( { input , row } , path ) => {
        input.checked = !this.unticked.has( path );
        row.classList.toggle( "checkin-change-out" , !input.checked );
      } );
      accept.disabled = paths.every( ( path ) => this.unticked.has( path ) );
    };
    const line = ( path ) => {
      const input = Dom.el( "input" , { class: "form-check-input" , attrs: { type: "checkbox" , "data-write": "" } , on: { change: () => {
        this.unticked[ input.checked ? "delete" : "add" ]( path );
        told();
      } } } );
      const row = Dom.el( "tr" , { children: [
        Dom.el( "th" , { attrs: { scope: "row" } , children: [ Dom.el( "label" , { class: "checkin-inline" , children: [ input , Dom.el( "span" , { text: label( path ) } ) ] } ) ] } ),
        cell( this.worded( path , now[ path ] ) , "text-body-secondary" ),
        cell( this.worded( path , changes[ path ] ) , "checkin-change-new fw-semibold" ),
      ] } );
      ticks.set( path , { input: input , row: row } );
      return row;
    };
    const cell = ( text , tone ) => Dom.el( "td" , { class: "checkin-change-value " + tone , text: text || "\u2014" } );
    box.replaceChildren(
      Dom.el( "h4" , { class: "h6" , text: CheckinScreens.text( "change_heading" ) } ),
      Dom.el( "p" , { class: "small mb-2" , text: CheckinScreens.text( "change_body" ) } ),
      Dom.el( "table" , { class: "table table-sm checkin-changes" , children: [
        Dom.el( "thead" , { children: [ Dom.el( "tr" , { children: [ "change_field" , "change_now" , "change_new" ].map( ( key ) => Dom.el( "th" , { text: CheckinScreens.text( key ) , attrs: { scope: "col" } } ) ) } ) ] } ),
        Dom.el( "tbody" , { children: paths.map( line ) } ),
      ] } ),
      Dom.el( "div" , { class: "row-actions" , children: [
        accept,
        CheckinScreens.button( CheckinScreens.text( "change_ignore" ) , () => this.answer( [] ) , { write: true } ),
      ] } ) );
    told();
  },

  // accepted: the paths to save. None ignores them all.
  async answer( accepted ) {
    const { desk } = CheckinScreens;
    const { code } = this , { id } = this.at;
    if ( this.answering ) return;
    this.answering = true;
    let done;
    const saved = await CheckinScreens.save( accepted.length ? "undo_edit" : "undo_ignore" , async () => { done = await desk.answerPhone( id , code , accepted ); } , () => desk.update( id , done.after , done.before ) );
    this.answering = false;
    if ( !saved || CheckinScreens.desk !== desk || !this.at || this.at.id !== id ) return;
    this.code = null;
    this.refresh();
    if ( accepted.length ) this.flash( CheckinScreens.text( "change_accepted" ) );
  },

  // ---- checking in ----------------------------------------------------------

  async checkIn( again ) {
    const { desk } = CheckinScreens;
    const family = this.at.id;
    const request = { children: this.here.map( ( child ) => child.id ) , again: again };
    const id = DocsCrypto.newId();
    const run = () => desk.checkIn( family , request , id );
    let visit;
    try {
      if ( CheckinScreens.admin ) await Undo.run( { label: CheckinScreens.text( "undo_check_in" ) , toast: true , do: async () => { visit = await run(); } , undo: () => desk.removeVisit( id ) } );
      else visit = await run();
    } catch ( error ) {
      if ( error.message !== "checkin_recent_visit" ) App.showError( Dom.worded( error ) );
      else if ( this.at && this.at.id === family ) this.askAgain( error.visit_id );
      return;
    }
    if ( CheckinScreens.desk !== desk ) return;
    // Not waited for: the next family can be looked up meanwhile.
    CheckinPrinter.visit( id , true );
    this.reset();
    this.flash( CheckinScreens.text( visit.code ? "checked_in_code" : "checked_in" , { name: visit.name , children: visit.children.map( ( each ) => each.name ).join( ", " ) , time: visit.time , code: visit.code } ) , false , id );
  },

  // They were checked in a moment ago, here or by another volunteer.
  askAgain( visit_id ) {
    // Asked under the button, where a double click on it does not land.
    this.paintWait( CheckinScreens.text( "just_checked_in" ),
      CheckinPrinter.button( visit_id , { class: "btn-sm" } ),
      CheckinScreens.button( CheckinScreens.text( "check_in_again" ) , () => this.checkIn( true ) , { tone: "warning" , class: "btn-sm" , write: true } ) );
    Dom.reveal( Dom.get( "check-in-choice" ) );
  },
} );
