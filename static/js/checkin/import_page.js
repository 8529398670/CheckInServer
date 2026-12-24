// Import: pick a full copy, look at what it would change, then save it (import.js
// does the work). It is for admins, as its undo deletes what was added.
const CheckinImportPage = CheckinScreens.add( {
  view: "import",
  admins: true,
  // No more rows than this of one kind are drawn; the counts are of all.
  MOST: 200,
  // "", "key" (asking for the encryption key of a copy), "plan", "saving" or "done".
  state: "",
  plan: null,
  file: null,
  // Counts the files picked, so that a slow one never replaces a later one.
  turn: 0,

  init() {
    const input = Dom.get( "import-copy-file" );
    Dom.get( "import-copy" ).addEventListener( "click" , () => input.click() );
    input.addEventListener( "change" , () => {
      const [ file ] = input.files;
      // So that the same file can be picked again.
      if ( file ) this.read( file ).finally( () => { input.value = ""; } );
    } );
    Dom.onSubmit( Dom.get( "import-key-form" ) , ( event ) => this.onKey( event ) );
    Dom.get( "import-key-cancel" ).addEventListener( "click" , () => this.reset() );
    // A reload would stop it half way.
    window.addEventListener( "beforeunload" , ( event ) => { if ( this.state === "saving" ) event.preventDefault(); } );
  },

  open() { this.paint(); },
  // What is shown is a plan, which another computer's changes do not touch.
  refresh() {},
  clear() { this.reset(); },
  editing() { return this.state !== "" && this.state !== "done"; },

  reset() {
    this.turn += 1;
    this.state = "";
    this.plan = null;
    this.file = null;
    Dom.get( "import-key" ).value = "";
    Dom.clear( Dom.get( "import-work" ) );
    this.paint();
  },

  // What was wrong with the last file or key says nothing about the next.
  calm() { Dom.show( Dom.get( "error-banner" ) , false ); },

  paint() {
    Dom.show( Dom.get( "import-start" ) , this.state === "" );
    Dom.show( Dom.get( "import-key-form" ) , this.state === "key" );
    Dom.show( Dom.get( "import-work" ) , [ "plan" , "saving" , "done" ].includes( this.state ) );
  },

  text( key , values ) { return CheckinScreens.text( "import_" + key , values ); },
  count( key , count ) { return CheckinScreens.count( "import_" + key , count ); },

  // ---- reading --------------------------------------------------------------

  async read( file ) {
    const { desk } = CheckinScreens;
    this.reset();
    this.calm();
    const { turn } = this;
    await Dom.busy( Dom.get( "import-copy" ) , async () => {
      try {
        const copy = CheckinCopy.read( new Uint8Array( await file.arrayBuffer() ) );
        if ( this.turn !== turn ) return;
        this.file = { name: file.name , copy: copy };
        const { scope } = desk.store.client;
        if ( CheckinCopy.fits( copy , scope ) ) await this.openCopy( scope );
        else {
          // Made before the encryption key was replaced.
          this.state = "key";
          Dom.text( Dom.get( "import-key-body" ) , this.text( "key_body" , { name: file.name } ) );
          this.paint();
          Dom.get( "import-key" ).focus();
        }
      } catch ( error ) {
        if ( this.turn === turn ) App.showError( Dom.worded( error ) );
      }
    } );
  },

  async openCopy( scope ) {
    const { desk } = CheckinScreens , { turn } = this;
    const held = await CheckinCopy.open( this.file.copy , scope );
    await desk.refresh();
    const plan = await CheckinImport.copy( held , desk , Boolean( Checkin.me.is_owner ) );
    if ( this.turn === turn && CheckinScreens.desk === desk ) this.show( plan );
  },

  async onKey( event ) {
    event.preventDefault();
    const input = Dom.get( "import-key" );
    const key = CheckinStore.keyIn( input.value );
    input.value = "";
    this.calm();
    const { turn } = this;
    try {
      if ( !key ) throw CheckinImport.fail( "checkin_bad_key" );
      await this.openCopy( DocsCrypto.parseToken( key ) );
    } catch ( error ) {
      if ( this.turn !== turn ) return;
      App.showError( Dom.worded( error ) );
      input.focus();
    }
  },

  // ---- the preview ----------------------------------------------------------

  show( plan ) {
    this.plan = plan;
    this.state = "plan";
    const added = Object.values( plan.missing ).reduce( ( sum , list ) => sum + list.length , 0 );
    this.save = CheckinScreens.button( "" , () => this.confirm() , { tone: "primary" } );
    Dom.swap( Dom.get( "import-work" ),
      Dom.el( "h3" , { class: "h5 text-break" , attrs: { tabindex: "-1" } , text: this.text( "heading_copy" , { name: this.file.name , date: plan.made_at ? new Date( plan.made_at ).toLocaleString() : "" } ) } ),
      Dom.el( "div" , { class: "checkin-stats" , children: [
        CheckinScreens.stat( added , this.text( "new" ) ),
        CheckinScreens.stat( plan.asks.length , this.text( "different" ) , plan.asks.length ? "warn" : "" ),
        CheckinScreens.stat( plan.same , this.text( "same" ) ),
      ] } ),
      ...this.parts( plan ),
      Dom.el( "div" , { class: "row-actions" , children: [ this.save , CheckinScreens.button( I18n.get( "ui.cancel" ) , () => this.reset() ) ] } ) );
    this.paint();
    this.told();
    Dom.get( "import-work" ).firstElementChild.focus();
  },

  // How many records the button will save, with the answers so far.
  told() {
    const count = CheckinImport.steps( this.plan ).length;
    Dom.text( this.save , count ? this.count( "save" , count ) : this.text( "nothing" ) );
    this.save.disabled = !count;
  },

  // A part that folds: its heading, with how many, and a line for each.
  part( key , list , line , options = {} ) {
    if ( !list.length ) return null;
    const rows = list.slice( 0 , this.MOST ).map( line );
    if ( list.length > this.MOST ) rows.push( Dom.el( "p" , { class: "text-body-secondary mb-0" , text: this.text( "more" , { count: ( list.length - this.MOST ).toLocaleString() } ) } ) );
    const fold = Dom.el( "details" , { class: "card mb-3 checkin-fold" , children: [
      Dom.el( "summary" , { class: "card-body" , children: [ Dom.el( "span" , { text: this.text( key ) + " " } ) , Dom.el( "span" , { class: "badge text-bg-" + ( options.tone || "secondary" ) , text: list.length.toLocaleString() } ) ] } ),
      Dom.el( "div" , { class: "card-body pt-0 checkin-import-rows" , children: [ ...( options.body ? [ Dom.el( "p" , { class: "text-body-secondary" , text: options.body } ) ] : [] ) , ...( options.tools || [] ) , ...rows ] } ),
    ] } );
    fold.open = Boolean( options.open );
    return fold;
  },

  line( title , aside , ...more ) {
    return Dom.el( "div" , { class: "checkin-import-row" , children: [
      Dom.el( "div" , { class: "checkin-pick" , children: [ Dom.el( "span" , { class: "fw-semibold text-break" , text: title } ) , ...( aside instanceof Node ? [ aside ] : [ Dom.el( "span" , { class: "text-body-secondary small" , text: aside } ) ] ) ] } ),
      ...more,
    ] } );
  },

  // "First Name: Ann → Anna"
  differences( list ) {
    return Dom.el( "ul" , { class: "small mb-0 checkin-import-changes" , children: list.map( ( { path , from , to } ) => Dom.el( "li" , { text: this.text( from === "" ? "change_set" : "change" , { field: CheckinScreens.fieldText( path ) , from: from , to: to === "" ? this.text( "empty" ) : to } ) } ) ) } );
  },

  left( plan ) {
    return this.part( "left" , plan.left , ( { name , reason } ) => this.line( name , "" , Dom.el( "div" , { class: "small" , text: Dom.worded( { message: reason } ) } ) ) , { tone: "warning" , open: true , body: this.text( "left_body" ) } );
  },

  // A list of answers to one question. options: [ value , text ].
  choose( label , options , value , change ) {
    const select = Dom.el( "select" , { class: "form-select form-select-sm" , attrs: { "aria-label": label } , children: options.map( ( [ each , text ] ) => Dom.el( "option" , { text: text , attrs: { value: each } } ) ) } );
    select.value = value;
    select.addEventListener( "change" , () => { change( select.value ); this.told(); } );
    return select;
  },

  // One answer for every question that can have it.
  all( options , plan , selects ) {
    return Dom.el( "div" , { class: "checkin-tools" , children: options.map( ( [ value , key ] ) => CheckinScreens.button( this.text( key ) , () => {
      plan.asks.forEach( ( ask ) => { ask.choice = value; } );
      selects.forEach( ( select ) => {
        select.value = value;
        select.dispatchEvent( new Event( "change" ) );
      } );
      this.told();
    } , { class: "btn-sm" } ) ) } );
  },

  parts( plan ) {
    const selects = [];
    const name = ( { collection , id , name: title } ) => ( collection !== "settings" ? title : id === CheckinDesk.WEBSITE_KEY ? CheckinScreens.text( CheckinDesk.WEBSITE_KEY.replaceAll( "-" , "_" ) + "_heading" ) : CheckinScreens.text( "setting_" + CheckinSettings.ofId( id ).path.replaceAll( "." , "_" ) ) );
    const kind = ( { collection } ) => this.text( "kind_" + collection );
    const ask = ( each ) => {
      const select = this.choose( this.text( "answer" , { name: name( each ) } ) , [ [ CheckinImport.SKIP , this.text( "keep_mine" ) ] , [ CheckinImport.ADD , this.text( "use_copy" ) ] ] , each.choice , ( choice ) => { each.choice = choice; } );
      selects.push( select );
      return this.line( name( each ) , kind( each ) , ...( each.differences.length ? [ this.differences( each.differences ) ] : [] ) , select );
    };
    return [
      plan.merged ? Dom.el( "p" , { class: "alert alert-info" , text: this.count( "merged" , plan.merged ) } ) : null,
      this.part( "different" , plan.asks , ask , { tone: "warning" , open: true , body: this.text( "different_body" ) , tools: [ this.all( [ [ CheckinImport.SKIP , "keep_all" ] , [ CheckinImport.ADD , "use_all" ] ] , plan , selects ) ] } ),
      this.left( plan ),
      ...Object.entries( plan.missing ).map( ( [ collection , list ] ) => this.part( "missing_" + collection , list , ( each ) => this.line( name( each ) , "" ) ) ),
    ];
  },

  // ---- saving ---------------------------------------------------------------

  async confirm() {
    const { desk } = CheckinScreens , { plan , turn } = this;
    const steps = CheckinImport.steps( plan );
    this.state = "saving";
    const progress = this.progress( "saving" );
    const { done , error } = await CheckinImport.run( desk , steps , progress );
    // Locked meanwhile: what was saved is saved, and the file can be read again.
    if ( this.turn !== turn || CheckinScreens.desk !== desk ) return;
    this.state = "done";
    if ( done.length ) this.remember( desk , steps , done );
    this.result( done , error );
  },

  progress( key ) {
    const bar = Dom.el( "div" , { class: "progress-bar" } );
    const told = Dom.el( "p" , { attrs: { role: "status" } , text: this.text( key ) } );
    Dom.swap( Dom.get( "import-work" ) , told , Dom.el( "div" , { class: "progress" , attrs: { "aria-hidden": "true" } , children: [ bar ] } ) );
    return ( at , total ) => { bar.style.width = ( 100 * at / total ) + "%"; };
  },

  // For Undo, here and with the keys. What was undone is done again with the
  // same steps.
  remember( desk , steps , done ) {
    let saved = done;
    const shown = () => CheckinScreens.desk === desk && this.state === "done";
    Undo.record( {
      label: this.text( "undo" ),
      undo: async () => {
        const kept = await CheckinImport.undo( desk , saved );
        if ( shown() ) this.finished( kept ? this.count( "undone_kept" , kept ) : this.text( "undone" ) );
      },
      redo: async () => {
        const again = await CheckinImport.run( desk , steps );
        saved = again.done;
        if ( again.error ) throw again.error;
        if ( shown() ) this.result( saved , null );
      },
    } );
    this.action = Undo.done[ Undo.done.length - 1 ];
  },

  // The button undoes this import, whatever else was done since.
  async takeBack() {
    const at = Undo.done.indexOf( this.action );
    if ( at < 0 ) return;
    Undo.done.push( ...Undo.done.splice( at , 1 ) );
    await Undo.undo();
  },

  result( done , error ) {
    const count = ( collection , added ) => done.filter( ( each ) => each.collection === collection && ( each.before === null ) === added ).length;
    const lines = CheckinKeys.COLLECTIONS.flatMap( ( collection ) => [ [ "added" , count( collection , true ) ] , [ "updated" , count( collection , false ) ] ].filter( ( [ , number ] ) => number ).map( ( [ what , number ] ) => this.text( what + "_" + collection , { count: number.toLocaleString() } ) ) );
    const node = [ lines.length ? Dom.el( "ul" , { children: lines.map( ( line ) => Dom.el( "li" , { text: line } ) ) } ) : null ];
    if ( error ) node.unshift( Dom.el( "p" , { class: "alert alert-warning" , text: this.text( "stopped" , { reason: Dom.worded( error ) } ) } ) );
    this.finished( this.text( error ? "part_done" : lines.length ? "done" : "nothing_done" ) , ...node , done.length ? CheckinScreens.button( I18n.get( "undo.button" ) , () => this.takeBack() ) : null );
  },

  finished( text , ...more ) {
    const heading = Dom.el( "h3" , { class: "h5" , attrs: { tabindex: "-1" } , text: text } );
    const undo = more.pop();
    Dom.swap( Dom.get( "import-work" ) , heading , ...more , Dom.el( "div" , { class: "row-actions" , children: [ CheckinScreens.button( this.text( "again" ) , () => this.reset() , { tone: "primary" } ) , ...( undo ? [ undo ] : [] ) ] } ) );
    heading.focus();
  },
} );
