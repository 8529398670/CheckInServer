// What the app's screens share. Each screen is an object on
// CheckinScreens.all, in a file of its own:
//
//   view          its data-view in index.html
//   init()        once, to wire its buttons
//   open( at )    it is being shown, unlocked. at is what go() was given:
//                 { family } or { day }. Opening what is open already keeps
//                 what was typed
//   refresh()     the records changed, here or on another computer, while it
//                 is showing. Nothing typed may be lost
//   clear()       the app locks: no family may stay in the page
//   admins        optional: true when only admins have it
//   part          optional: the id of the part it has of a screen that also
//                 works locked, whose own file shows that screen
//   owners        optional: true when only the owner has that part
//   editing()     optional: whether a reload would lose something typed
//
// at is kept in the browser's history, so Back and a reload find the same
// family. It is never in the address, which goes to the server.
const CheckinScreens = {
  all: [],

  add( screen ) {
    this.all.push( screen );
    return screen;
  },

  get desk() { return Checkin.desk; },
  get values() { return Checkin.desk.index.values; },
  get admin() { return App.isAdmin( Checkin.me ); },

  init() {
    this.all.forEach( ( screen ) => {
      if ( screen.part ) Dom.show( Dom.get( screen.part ) , !screen.owners || Boolean( Checkin.me.is_owner ) );
      else Dom.show( document.querySelector( '.view[data-view="' + screen.view + '"]' ) , !screen.admins || this.admin );
      screen.init();
    } );
    Fresh.holdWhile( () => this.all.some( ( screen ) => Boolean( screen.editing && screen.editing() ) ) );
  },

  // Whether a screen needs the app unlocked as a whole.
  has( view ) { return this.all.some( ( screen ) => screen.view === view && !screen.part ); },
  showing() { return this.all.find( ( screen ) => screen.view === Nav.current() ) || null; },

  // Shows a screen at a family or a day.
  go( view , at ) {
    window.history.pushState( at || null , "" , Nav.pathOf( view ) );
    if ( !Fresh.swap() ) Nav.render();
  },

  // Notes what the showing screen is at now, without a step in the history.
  mark( at ) {
    window.history.replaceState( at || null , "" );
  },

  open() {
    const screen = this.showing();
    if ( screen ) screen.open( window.history.state || {} );
  },

  refresh() {
    const screen = this.showing();
    if ( screen ) screen.refresh();
  },

  clear() {
    this.all.forEach( ( screen ) => screen.clear() );
    CheckinPrintPage.close();
    // A question may name a family.
    const asked = bootstrap.Modal.getInstance( Dom.get( "confirm-modal" ) );
    if ( asked ) asked.hide();
    Dom.clear( Dom.get( "confirm-text" ) );
  },

  // ---- pieces (text, count and button are in pieces.js) ----------------------

  ...CheckinPieces,

  // Whether a part that folds was left open is this browser's. Until then it
  // is as index.html has it. toggled() runs when it opens or shuts, unlocked.
  rememberOpen( part , toggled ) {
    const key = "checkin-open-" + part.id;
    try {
      const left = window.localStorage.getItem( key );
      if ( left !== null ) part.open = left === "1";
    } catch ( error ) { /* as it is */ }
    part.addEventListener( "toggle" , () => {
      try { window.localStorage.setItem( key , part.open ? "1" : "0" ); } catch ( error ) { /* not remembered */ }
      if ( toggled && this.desk ) toggled();
    } );
  },

  // What a field of a record is called. One inside a list (children.<id>.notes)
  // goes by the list's name.
  fieldText( path ) {
    const [ list ] = path.split( "." );
    return this.text( "change_" + ( [ "children" , "pickup" ].includes( list ) ? list : path.replaceAll( "." , "_" ) ) ) || path;
  },

  // What a field holds, or "" for nothing: a person by name, a list as one line.
  valueText( value ) {
    if ( value === null || value === undefined ) return "";
    if ( Array.isArray( value ) ) return value.map( ( each ) => this.valueText( each ) ).filter( Boolean ).join( ", " );
    if ( typeof value !== "object" ) return String( value );
    if ( value.parent_one ) return CheckinRules.name( CheckinRules.family( value ) );
    return value.name || CheckinRules.full( value );
  },

  pill( text , tone ) {
    return Dom.el( "span" , { class: "checkin-pill" + ( tone ? " checkin-pill-" + tone : "" ) , text: text } );
  },

  // One of the big numbers over a list.
  stat( number , label , tone ) {
    return Dom.el( "div" , { class: "checkin-stat" + ( tone ? " checkin-stat-" + tone : "" ) , children: [
      Dom.el( "div" , { class: "checkin-stat-number" , text: number.toLocaleString() } ),
      Dom.el( "div" , { class: "checkin-stat-label" , text: label } ),
    ] } );
  },

  empty( text ) {
    return Dom.el( "p" , { class: "text-body-secondary mb-0" , text: text } );
  },

  // A family's name on the left and something about it on the right, to pick.
  pick( name , aside , run ) {
    return Dom.el( "button" , { class: "list-group-item list-group-item-action checkin-pick" , attrs: { type: "button" } , on: { click: run } , children: [
      Dom.el( "span" , { class: "fw-semibold text-break" , text: name } ),
      ...( aside instanceof Node ? [ aside ] : [ Dom.el( "span" , { class: "text-body-secondary small" , text: aside } ) ] ),
    ] } );
  },

  // A file from the desk: { name , bytes }, a spreadsheet unless type says
  // otherwise.
  download( { name , bytes , type = CheckinExport.TYPE } ) {
    const url = URL.createObjectURL( new Blob( [ bytes ] , { type: type } ) );
    const link = Dom.el( "a" , { attrs: { href: url , download: name } } );
    document.body.append( link );
    link.click();
    link.remove();
    window.setTimeout( () => URL.revokeObjectURL( url ) , 60 * 1000 );
  },

  // Runs one change. undo is left out where it cannot be taken back, which
  // includes every deletion of a family or a visit by someone who is not an
  // admin: the server would refuse it. Answers whether it worked.
  async save( label , run , undo ) {
    try {
      if ( undo ) await Undo.run( { label: this.text( label ) , toast: true , do: run , undo: undo } );
      else await run();
      return true;
    } catch ( error ) {
      App.showError( Dom.worded( error ) );
      return false;
    }
  },
};
