// Here now: the children who are here, and checking them out. Only with the
// pickup setting code_checkout. A code finds every family that has it, by name,
// and never picks one: two computers without a connection may give the same one.
const CheckinHereNow = CheckinScreens.add( {
  view: "here-now",
  // The visit someone is being checked out of, and who was unticked.
  at: "",
  staying: new Set(),

  init() {
    this.search = Dom.get( "here-now-search" );
    this.search.addEventListener( "input" , () => {
      this.close();
      this.paint();
    } );
    // Enter opens the only one found.
    this.search.addEventListener( "keydown" , ( event ) => {
      if ( event.key !== "Enter" || event.isComposing || !CheckinScreens.desk || !this.search.value.trim() ) return;
      event.preventDefault();
      const rows = CheckinScreens.desk.hereNow( this.search.value.trim() );
      if ( rows.length === 1 && App.currentUser.role !== "viewer" ) this.begin( rows[ 0 ].visit.id );
    } );
  },

  open() {
    this.refresh();
    if ( !this.at ) this.search.focus( { preventScroll: true } );
  },

  refresh() {
    const on = CheckinScreens.desk.pickup === "code_checkout";
    Dom.show( Dom.get( "here-now-off" ) , !on );
    Dom.show( Dom.get( "here-now-on" ) , on );
    if ( on ) this.paint();
  },

  clear() {
    this.close();
    this.search.value = "";
    [ "here-now-totals" , "here-now-list" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
  },

  close() {
    this.at = "";
    this.staying.clear();
  },

  editing() { return this.at !== ""; },

  // Asks who goes, and with whom.
  begin( id ) {
    this.close();
    this.at = id;
    this.paint();
    const open = Dom.get( "here-now-list" ).querySelector( ".checkin-out input[type=text]" );
    if ( open ) open.focus( { preventScroll: true } );
  },

  paint() {
    const { desk } = CheckinScreens;
    const text = this.search.value.trim();
    const rows = desk.hereNow( text );
    const all = desk.hereNow( "" );
    const children = all.reduce( ( sum , row ) => sum + row.children.length , 0 );
    Dom.swap( Dom.get( "here-now-totals" ),
      CheckinScreens.stat( children , CheckinScreens.text( "total_here" ) ),
      CheckinScreens.stat( all.length , CheckinScreens.text( "total_families" ) ) );
    if ( this.at && !rows.some( ( row ) => row.visit.id === this.at ) ) this.close();
    // Someone else's change must not take away what is being typed.
    const now = JSON.stringify( [ rows.map( ( { visit , children: here } ) => [ visit.id , here ] ) , this.at ] );
    const list = Dom.get( "here-now-list" );
    if ( this.at && now === this.shown && list.children.length ) return;
    this.shown = now;
    Dom.swap( list , ...( rows.length ? rows.map( ( row ) => this.row( row ) ) : [ CheckinScreens.empty( CheckinScreens.text( text ? "here_now_no_match" : "here_now_nobody" ) ) ] ) );
  },

  row( { visit , family , children } ) {
    const head = Dom.el( "div" , { class: "d-flex flex-wrap align-items-center gap-2" , children: [
      Dom.el( "div" , { class: "checkin-family" , children: [
        Dom.el( "div" , { class: "fw-semibold text-break" , text: visit.name } ),
        Dom.el( "div" , { class: "text-break" , text: children.map( ( each ) => each.name ).join( ", " ) } ),
      ] } ),
      ...( visit.code ? [ Dom.el( "span" , { class: "checkin-code" , text: visit.code } ) ] : [] ),
      Dom.el( "span" , { class: "small text-body-secondary" , text: visit.time } ),
      ...( this.at === visit.id ? [] : [ CheckinScreens.button( CheckinScreens.text( "check_out" ) , () => this.begin( visit.id ) , { tone: "primary" , write: true , label: CheckinScreens.text( "check_out_named" , { name: visit.name } ) } ) ] ),
    ] } );
    return Dom.el( "div" , { class: "list-group-item" , children: [ head , ...( this.at === visit.id ? [ this.leaving( visit , family , children ) ] : [] ) ] } );
  },

  // Who goes, and with whom.
  leaving( visit , family , children ) {
    const record = family && family.data;
    const notes = new Map( record ? record.children.map( ( each ) => [ each.id , each.notes ] ) : [] );
    const to = Dom.el( "input" , { class: "form-control" , attrs: { type: "text" , maxlength: "200" , autocomplete: "off" , id: "here-now-to" } } );
    const people = record ? [ ...CheckinRules.parents( record ).map( ( each ) => CheckinRules.full( each ) ) , ...record.pickup.map( ( each ) => each.name ) ].filter( Boolean ) : [];
    const go = CheckinScreens.button( CheckinScreens.text( "check_out" ) , () => {} , { tone: "primary" , write: true } );
    Dom.onPress( go , () => this.checkOut( visit , children.filter( ( each ) => !this.staying.has( each.id ) ).map( ( each ) => each.id ) , to.value ) );
    const ticks = children.map( ( each ) => {
      const input = Dom.el( "input" , { class: "form-check-input" , attrs: { type: "checkbox" } , on: { change: () => {
        this.staying[ input.checked ? "delete" : "add" ]( each.id );
        go.disabled = this.staying.size >= children.length;
      } } } );
      input.checked = !this.staying.has( each.id );
      return Dom.el( "label" , { class: "checkin-child" , children: [
        input , Dom.el( "span" , { class: "checkin-child-name" , text: each.name } ),
        ...( notes.get( each.id ) ? [ Dom.el( "span" , { class: "checkin-child-notes" , text: notes.get( each.id ) } ) ] : [] ),
      ] } );
    } );
    return Dom.el( "div" , { class: "checkin-out" , children: [
      ...ticks,
      Dom.el( "label" , { class: "form-label mb-0" , text: CheckinScreens.text( "picked_up_by" ) , attrs: { for: "here-now-to" } } ),
      ...( people.length ? [ Dom.el( "div" , { class: "d-flex flex-wrap gap-2" , children: people.map( ( name ) => CheckinScreens.button( name , () => { to.value = name; } , { class: "btn-sm" } ) ) } ) ] : [] ),
      to,
      Dom.el( "div" , { class: "row-actions" , children: [ go , CheckinScreens.button( I18n.get( "ui.cancel" ) , () => {
        this.close();
        this.paint();
      } ) ] } ),
    ] } );
  },

  async checkOut( visit , children , to ) {
    const { desk } = CheckinScreens;
    if ( !await CheckinScreens.save( "undo_check_out" , () => desk.checkOut( visit.id , children , to ) , () => desk.undoCheckOut( visit.id , children ) ) ) return;
    if ( CheckinScreens.desk !== desk ) return;
    this.close();
    this.search.value = "";
    this.paint();
    this.search.focus( { preventScroll: true } );
  },
} );
