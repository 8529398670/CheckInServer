// Codes to try a scanner or a phone with: a barcode, a family's own link and
// what a phone shows after signing up, all of nobody, drawn as wide as asked.
// Scanned here, each one says that it was read.
const CheckinScannerTest = CheckinScreens.add( {
  view: "scanner-test",
  admins: true,

  // In inches.
  WIDTHS: [ 0.8 , 1 , 1.2 , 1.4 , 1.8 , 2.4 ],
  // A scanner that does not press Enter is done after this long.
  PAUSE_MS: 1000,

  // The codes shown: { text , node , read }.
  codes: [],

  init() {
    this.field = Dom.get( "scanner-test-field" );
    this.width = Dom.get( "scanner-test-width" );
    this.width.replaceChildren( ...this.WIDTHS.map( ( wide ) => Dom.el( "option" , { text: CheckinScreens.text( "scanner_width" , { width: wide } ) , attrs: { value: String( wide ) } } ) ) );
    this.width.value = "1.2";
    this.width.addEventListener( "change" , () => this.paint() );
    this.field.addEventListener( "input" , () => {
      window.clearTimeout( this.timer );
      if ( !this.found() ) this.timer = window.setTimeout( () => this.scanned() , this.PAUSE_MS );
    } );
    this.field.addEventListener( "keydown" , ( event ) => {
      if ( event.key !== "Enter" || event.isComposing ) return;
      event.preventDefault();
      this.scanned();
    } );
    Dom.onPress( Dom.get( "scanner-test-print" ) , () => this.print() );
  },

  open() { return this.paint(); },

  // Drawing them again forgets what was read, so only for other settings.
  refresh() {
    if ( this.drawn !== this.settings() ) this.paint();
  },

  // What the codes depend on.
  settings() {
    const { desk , values } = CheckinScreens;
    return JSON.stringify( [ desk.websiteKey ? desk.websiteKey.public : "" , values[ "site.public_url" ] , CheckinLook.of( values ) ] );
  },

  clear() {
    window.clearTimeout( this.timer );
    this.asked = null;
    this.codes = [];
    this.field.value = "";
    [ "scanner-test-note" , "scanner-test-state" , "scanner-test-codes" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
  },

  // ---- a family of nobody ---------------------------------------------------

  // The app's own barcodes start with 9.
  BARCODE: "0000000011",
  // No family has it, so the link opens nothing.
  SECRET: "SCANNERTESTSCANNERTESTSCAN",

  // What a phone sends for a family with this many children.
  sheet( count ) {
    const names = [ "Ana" , "Ben" , "Clara" , "Diego" , "Elena" , "Felix" ];
    return PhoneCode.sheet( CheckinRules.family( {
      parent_one: { first_name: "Maria" , last_name: "Sample" , phone_number: "937-555-0142" , email_address: "maria@example.org" },
      parent_two: { first_name: "Juan" , last_name: "Sample" , phone_number: "937-555-0143" },
      address: { street: "123 Maple St" , city: "Dayton" , state: "OH" , zipcode: "45424" },
      children: names.slice( 0 , count ).map( ( name , at ) => ( { id: "scannertest" + at , first_name: name , last_name: "Sample" , birth_date: "2022-0" + ( at + 1 ) + "-15" , sex: at % 2 ? "male" : "female" } ) ),
      pickup: [ { id: "scannertest" , name: "Rosa Sample" , phone_number: "937-555-0144" } ],
    } ) );
  },

  // ---- the codes ------------------------------------------------------------

  async paint() {
    const { desk , values } = CheckinScreens;
    this.clear();
    const asked = {};
    this.asked = asked;
    this.drawn = this.settings();
    const site = values[ "site.public_url" ];
    const online = Boolean( site && desk.websiteKey );
    // Without the website there are only barcodes.
    Dom.text( Dom.get( "scanner-test-note" ) , online ? "" : CheckinScreens.text( "scanner_no_website" ) );
    Dom.text( Dom.get( "scanner-test-state" ) , CheckinScreens.text( "scanner_drawing" ) );
    this.field.focus();
    const wide = Number( this.width.value ) , holder = Dom.get( "scanner-test-codes" );
    try {
      await CheckinPass.ready;
      if ( this.asked !== asked ) return;
      const codes = [ this.lines( this.BARCODE , wide ) , this.square( CheckinScreens.text( "scanner_number" ) , this.BARCODE + "2" , wide ) ];
      const online_codes = [];
      if ( online ) {
        online_codes.push( this.square( CheckinScreens.text( "scanner_pass" ) , CheckinPass.code( { site: site , barcode: this.BARCODE } ) , wide ) );
        online_codes.push( this.square( CheckinScreens.text( "scanner_link" ) , CheckinPass.code( { site: site , secret: this.SECRET } ) , wide ) );
        for ( const count of [ 1 , 3 , 6 ] ) {
          const text = await PhoneCode.seal( { sheet: this.sheet( count ) , sign_up: PhoneCode.newId() } , desk.websiteKey.public );
          online_codes.push( this.square( CheckinScreens.count( "scanner_sign_up" , count ) , text , wide ) );
        }
      }
      // Locked, or another width was picked, meanwhile.
      if ( this.asked !== asked ) return;
      holder.append( this.row( CheckinScreens.text( "scanner_barcode" ) , codes ) );
      if ( online_codes.length ) holder.append( this.row( CheckinScreens.text( "scanner_website" ) , online_codes ) );
      this.codes = codes.concat( online_codes );
      this.count();
    } catch ( error ) {
      if ( this.asked === asked ) App.showError( Dom.worded( error ) );
    }
  },

  row( label , cells ) {
    return Dom.el( "section" , { class: "scanner-row" , children: [
      Dom.el( "h3" , { class: "h6" , text: label } ),
      Dom.el( "div" , { class: "scanner-cells" , children: cells.map( ( each ) => each.node ) } ),
    ] } );
  },

  // One code: its picture, wide by high inches, and what it is.
  code( text , picture , wide , high , title , size ) {
    picture.style.width = wide + "in";
    picture.style.height = high + "in";
    return { text: text , read: false , node: Dom.el( "figure" , { class: "scanner-code" , children: [
      Dom.el( "div" , { class: "scanner-picture" , children: [ picture ] } ),
      Dom.el( "figcaption" , { children: [ Dom.el( "strong" , { text: title } ) , Dom.el( "span" , { text: size } ) ] } ),
    ] } ) };
  },

  square( title , text , wide ) {
    const across = CheckinPass.layout( text ).getModuleCount();
    const picture = CheckinPass.canvas( text , 900 );
    picture.setAttribute( "role" , "img" );
    picture.setAttribute( "aria-label" , title );
    return this.code( text , picture , wide , wide , title , CheckinScreens.text( "scanner_size" , { squares: across , letters: text.length } ) );
  },

  // A barcode, as much smaller or larger as the squares are.
  lines( text , wide ) {
    const { path , across } = CheckinPrintPage.bars( text );
    const svg = CheckinTag.node( "svg" , { viewBox: "0 0 " + across + " 10" , preserveAspectRatio: "none" , role: "img" , "aria-label": text } );
    svg.append( CheckinTag.node( "path" , { d: path } ) );
    return this.code( text , svg , 1.5 * wide / 1.2 , 0.4 * wide / 1.2 , text , "" );
  },

  // ---- scanning -------------------------------------------------------------

  // Marks the code that the field holds, whatever Caps Lock did to it.
  found() {
    const typed = this.field.value.trim().toLowerCase();
    const code = typed && this.codes.find( ( { text } ) => text.toLowerCase() === typed );
    if ( !code ) return false;
    code.read = true;
    code.node.classList.add( "scanner-read" );
    this.field.value = "";
    this.count();
    return true;
  },

  scanned() {
    window.clearTimeout( this.timer );
    const text = this.field.value.trim();
    if ( !text || this.found() ) return;
    this.field.value = "";
    Dom.text( Dom.get( "scanner-test-state" ) , CheckinScreens.text( "scanner_other" , { count: text.length , text: text.length > 80 ? text.slice( 0 , 80 ) + "…" : text } ) );
  },

  count() {
    Dom.text( Dom.get( "scanner-test-state" ) , CheckinScreens.text( "scanner_read" , { read: this.codes.filter( ( each ) => each.read ).length , all: this.codes.length } ) );
  },

  // ---- printing -------------------------------------------------------------

  // The codes on Letter paper, as they are on the screen.
  async print() {
    if ( !this.codes.length ) return;
    // A copied canvas is empty until it is drawn again.
    const drawn = Dom.get( "scanner-test-codes" ) , codes = drawn.cloneNode( true );
    codes.removeAttribute( "id" );
    const from = drawn.querySelectorAll( "canvas" );
    codes.querySelectorAll( "canvas" ).forEach( ( canvas , at ) => canvas.getContext( "2d" ).drawImage( from[ at ] , 0 , 0 ) );
    const page = Dom.el( "div" , { class: "scanner-page" , children: [
      Dom.el( "h2" , { text: CheckinScreens.text( "scanner_heading" ) } ),
      Dom.el( "p" , { text: CheckinScreens.text( "scanner_print_note" , { width: this.width.value } ) } ),
      codes,
    ] } );
    try {
      await CheckinPrintPage.show( ( sheet ) => sheet.append( page ) , "8.5in 11in" , "0.5in" );
    } catch ( error ) {
      App.showError( Dom.worded( error ) );
    }
    this.field.focus();
  },
} );
