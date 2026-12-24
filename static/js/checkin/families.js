// Families: find a family and edit it. Under an empty search box are today's
// check-ins, everyone, and the possible duplicates, to merge.
const CheckinFamilies = CheckinScreens.add( {
  view: "families",
  form: null,
  // The family in the editor, and the screen to return to after it.
  id: "",
  back: "",

  init() {
    this.search = Dom.get( "families-search" );
    this.search.addEventListener( "input" , () => {
      // Asking for someone else puts an untouched editor away.
      if ( this.form && !this.form.changed() ) this.close( false );
      this.paintList();
    } );
    [ "families-today" , "families-all" , "families-duplicates" ].forEach( ( id ) => this.rememberOpen( Dom.get( id ) ) );
    Dom.onPress( Dom.get( "family-save" ) , () => this.save() );
    Dom.get( "family-cancel" ).addEventListener( "click" , () => this.leave() );
    Dom.get( "family-check-in" ).addEventListener( "click" , () => CheckinScreens.go( "check-in" , { family: this.id } ) );
    Dom.onPress( Dom.get( "family-delete" ) , () => this.remove() );
    Dom.onPress( Dom.get( "family-new-code" ) , () => this.newCode() );
    CheckinPass.toggle( Dom.get( "family-pass-button" ) , Dom.get( "family-pass" ) , () => CheckinScreens.desk.pass( this.id ) );
  },

  // Whether each part was left open is this browser's. Until then it is as
  // index.html has it.
  rememberOpen( part ) {
    const key = "checkin-open-" + part.id;
    try {
      const left = window.localStorage.getItem( key );
      if ( left !== null ) part.open = left === "1";
    } catch ( error ) { /* as it is */ }
    part.addEventListener( "toggle" , () => {
      try { window.localStorage.setItem( key , part.open ? "1" : "0" ); } catch ( error ) { /* not remembered */ }
      if ( CheckinScreens.desk ) this.paintPanels();
    } );
  },

  open( { family , back } ) {
    this.back = back || "";
    if ( family && family !== this.id ) this.edit( family );
    else if ( !family && this.form ) this.close( false );
    this.refresh();
    if ( !this.form ) this.search.focus( { preventScroll: true } );
  },

  refresh() {
    this.paintList();
    if ( this.form && !CheckinScreens.desk.index.family( this.id ) ) {
      this.close( false );
      this.paintList();
      App.showError( I18n.get( "errors.checkin_gone" ) );
    }
  },

  clear() {
    this.close( false );
    this.search.value = "";
    [ "families-list" , "families-today-list" , "families-all-list" , "families-duplicates-list" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
  },

  editing() { return this.form !== null && this.form.changed(); },

  // ---- the lists ------------------------------------------------------------

  // aside: what stands on the right.
  row( summary , aside ) {
    const { index } = CheckinScreens.desk;
    const family = index.family( summary.id );
    const badges = [];
    if ( family.pending || index.visitsOf( family.id ).some( ( visit ) => visit.pending ) ) badges.push( Dom.badge( CheckinScreens.text( "badge_waiting" ) , "secondary" ) );
    if ( family.data.barcodes.some( ( code ) => index.byBarcode( code ).length > 1 ) ) badges.push( Dom.badge( CheckinScreens.text( "badge_barcode" ) , "warning" ) );
    const right = Dom.el( "span" , { class: "d-flex flex-wrap justify-content-end align-items-center gap-2" , children: [ ...badges , Dom.el( "span" , { class: "text-body-secondary small" , text: aside } ) ] } );
    return CheckinScreens.pick( summary.name + ( summary.children ? " (" + summary.children + ")" : "" ) , right , () => CheckinScreens.go( this.view , { family: summary.id } ) );
  },

  paintList() {
    const { desk } = CheckinScreens;
    const typed = desk.barcodeIn( this.search.value );
    // The editor has the screen to itself.
    const searching = typed !== "" && !this.form;
    Dom.show( Dom.get( "families-panels" ) , typed === "" && !this.form );
    Dom.show( Dom.get( "families-list" ) , searching );
    if ( !searching ) {
      Dom.clear( Dom.get( "families-list" ) );
      if ( !this.form ) this.paintPanels();
      return;
    }
    if ( typed.length < 2 ) {
      Dom.swap( Dom.get( "families-list" ) , CheckinScreens.empty( CheckinScreens.text( "type_more" ) ) );
      return;
    }
    const cards = desk.index.byBarcode( typed ).map( ( family ) => desk.index.summary( family ) );
    const found = cards.concat( desk.search( typed , 50 ).filter( ( each ) => !cards.some( ( card ) => card.id === each.id ) ) );
    Dom.swap( Dom.get( "families-list" ) , ...( found.length ? found.map( ( each ) => this.row( each , this.when( each ) ) ) : [ CheckinScreens.empty( CheckinScreens.text( "nobody_found" ) ) ] ) );
  },

  // When they last came.
  when( { last } ) { return last ? last.date + " " + last.time : CheckinScreens.text( "never_came" ); },

  paintPanels() {
    const { desk } = CheckinScreens;
    const today = desk.hereToday();
    Dom.text( Dom.get( "families-today-title" ) , CheckinScreens.text( today.length ? "today" : "today_none" ) );
    Dom.text( Dom.get( "families-today-count" ) , today.length || "" );
    Dom.swap( Dom.get( "families-today-list" ) , ...( Dom.get( "families-today" ).open ? today.map( ( each ) => this.row( each , each.last.time ) ) : [] ) );
    const all = desk.everyone();
    Dom.text( Dom.get( "families-all-count" ) , all.length || "" );
    Dom.swap( Dom.get( "families-all-list" ) , ...( Dom.get( "families-all" ).open ? all.map( ( each ) => this.row( each , this.when( each ) ) ) : [] ) );
    const groups = desk.duplicates();
    Dom.text( Dom.get( "families-duplicates-count" ) , groups.length || "" );
    const list = Dom.get( "families-duplicates-list" );
    if ( !Dom.get( "families-duplicates" ).open ) return Dom.clear( list );
    // Someone else's change must not undo what was picked here.
    const now = JSON.stringify( groups );
    if ( list.children.length && now === this.groups ) return;
    this.groups = now;
    Dom.swap( list , ...( groups.length ? groups.map( ( group , at ) => this.group( group.members , at ) ) : [ CheckinScreens.empty( CheckinScreens.text( "duplicates_none" ) ) ] ) );
  },

  // ---- merging --------------------------------------------------------------

  // Kept unless someone picks another: the one that came most, then the one
  // registered first.
  keeper( members ) {
    const made = ( { id } ) => Date.parse( CheckinScreens.desk.index.family( id ).data.created_at ) || Infinity;
    return members.slice().sort( ( a , b ) => b.visits - a.visits || ( made( a ) === made( b ) ? 0 : made( a ) - made( b ) ) )[ 0 ].id;
  },

  group( members , at ) {
    const { admin } = CheckinScreens;
    const keeper = this.keeper( members );
    const rows = members.map( ( member ) => {
      const { address , last , registered } = member;
      const facts = [
        member.children , member.barcodes.join( ", " ) , ...member.parents.flatMap( ( each ) => [ each.phone_number , each.email_address ] ),
        [ address.street , address.city ].filter( Boolean ).join( ", " ),
        CheckinScreens.count( "came" , member.visits ),
        last && CheckinScreens.text( "last_came" , { date: last.date } ),
        registered && CheckinScreens.text( "registered" , { date: registered.date } ),
      ].filter( Boolean ).join( " · " );
      const keep = Dom.el( "input" , { class: "form-check-input" , attrs: { type: "radio" , name: "keep-" + at } } );
      const include = Dom.el( "input" , { class: "form-check-input" , attrs: { type: "checkbox" } } );
      keep.checked = member.id === keeper;
      include.checked = true;
      const choice = ( input , key ) => Dom.el( "label" , { class: "checkin-inline small" , children: [ input , Dom.el( "span" , { text: CheckinScreens.text( key ) } ) ] } );
      const node = Dom.el( "div" , { class: "checkin-duplicate" , children: [
        ...( admin ? [ choice( keep , "keep" ) , choice( include , "include" ) ] : [] ),
        Dom.el( "div" , { class: "checkin-family" , children: [
          Dom.el( "div" , { class: "d-flex flex-wrap align-items-center gap-2" , children: [
            CheckinScreens.button( member.name , () => CheckinScreens.go( this.view , { family: member.id } ) , { tone: "link" , class: "p-0 fw-semibold text-start" } ),
            ...member.reasons.map( ( reason ) => Dom.badge( CheckinScreens.text( "reason_" + reason ) , "secondary" ) ),
          ] } ),
          Dom.el( "div" , { class: "small text-body-secondary text-break" , text: facts } ),
        ] } ),
      ] } );
      return { member: member , keep: keep , include: include , node: node };
    } );
    const box = Dom.el( "div" , { class: "checkin-duplicates" , children: rows.map( ( row ) => row.node ) } );
    if ( !admin ) return box;
    const button = CheckinScreens.button( "" , () => this.merge( rows ) , { tone: "primary" , class: "btn-sm align-self-start" } );
    // The kept one is always part of it.
    const told = () => {
      rows.forEach( ( { keep , include , node } ) => {
        if ( keep.checked ) include.checked = true;
        include.disabled = keep.checked;
        node.classList.toggle( "checkin-duplicate-out" , !include.checked );
      } );
      const count = rows.filter( ( row ) => row.include.checked ).length;
      Dom.text( button , CheckinScreens.text( "merge" , { count: count } ) );
      button.disabled = count < 2;
    };
    box.addEventListener( "change" , told );
    told();
    box.append( button );
    return box;
  },

  async merge( rows ) {
    const { desk } = CheckinScreens;
    const kept = rows.find( ( row ) => row.keep.checked ).member;
    const others = rows.filter( ( row ) => row.include.checked && row.member !== kept ).map( ( row ) => row.member.id );
    if ( !await Dom.confirm( CheckinScreens.count( "merge_confirm" , others.length , { name: kept.name } ) ) ) return;
    if ( !await CheckinScreens.save( "" , () => desk.merge( kept.id , others ) ) ) return;
    Dom.toast( CheckinScreens.text( "merged" ) , "ok" );
  },

  // ---- the editor -----------------------------------------------------------

  edit( id ) {
    let family;
    try {
      family = CheckinScreens.desk.family( id );
    } catch ( error ) {
      this.close( false );
      App.showError( Dom.worded( error ) );
      return;
    }
    this.close( false );
    this.search.value = "";
    this.id = id;
    this.form = new FamilyForm( Dom.get( "family-form" ) , { family: family.record } );
    Dom.text( Dom.get( "family-heading" ) , CheckinScreens.text( "edit_heading" , { name: family.name } ) );
    Dom.show( Dom.get( "family-delete" ) , CheckinScreens.admin );
    Dom.show( Dom.get( "family-new-code" ) , CheckinScreens.desk.linking() );
    // A record of a newer release is shown, not changed.
    Dom.show( Dom.get( "family-save" ) , CheckinScreens.desk.index.family( id ).readable !== false );
    Dom.show( Dom.get( "family-editor" ) , true );
  },

  // again: show the lists that were under it.
  close( again ) {
    this.form = null;
    this.id = "";
    Dom.show( Dom.get( "family-editor" ) , false );
    CheckinPass.hide( Dom.get( "family-pass-button" ) , Dom.get( "family-pass" ) );
    [ "family-form" , "family-heading" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
    if ( Nav.current() === this.view && window.history.state && window.history.state.family ) CheckinScreens.mark( null );
    if ( again ) {
      this.paintList();
      this.search.focus();
    }
  },

  // Back to the check-in screen with the family there, or to the lists.
  leave() {
    const { id , back } = this;
    this.close( !back );
    if ( back ) CheckinScreens.go( back , { family: id } );
  },

  async save() {
    const { desk } = CheckinScreens;
    const { form , id } = this;
    if ( !form.changed() ) {
      Dom.toast( I18n.get( "ui.unchanged" ) , "ok" );
      if ( this.back ) this.leave();
      return;
    }
    const before = form.family , entered = form.read();
    let after;
    if ( !await CheckinScreens.save( "undo_edit" , async () => { after = await desk.update( id , before , entered ); } , () => desk.update( id , after , before ) ) ) return;
    if ( this.form !== form ) return;
    if ( this.back ) return this.leave();
    this.edit( id );
  },

  // For a lost phone, or a link that got around.
  async newCode() {
    const { desk } = CheckinScreens;
    const { id } = this;
    if ( !await Dom.confirm( CheckinScreens.text( "new_code_confirm" , { name: CheckinRules.name( this.form.family ) } ) ) ) return;
    if ( CheckinScreens.desk !== desk || !await CheckinScreens.save( "" , () => desk.newLink( id ) ) ) return;
    CheckinPass.hide( Dom.get( "family-pass-button" ) , Dom.get( "family-pass" ) );
    Dom.toast( CheckinScreens.text( "new_code_made" ) , "ok" );
  },

  async remove() {
    const { desk } = CheckinScreens;
    const { id } = this;
    let record;
    if ( !await CheckinScreens.save( "undo_delete" , async () => { record = await desk.remove( id ); } , () => desk.putBack( id , record ) ) ) return;
    if ( CheckinScreens.desk === desk ) this.close( true );
  },
} );
