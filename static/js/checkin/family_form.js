// The form for one family, the same for a new one (New family, and on the
// check-in screen), for editing one (Families), and on the family's own phone
// (site/www/join.js).
//
// It is no <form>: a scanner ends each barcode with Enter, which would send a
// half-filled one.
class FamilyForm {
  // desk: how many of its group's 12 columns each takes on a wide desk screen.
  static parent = [
    { name: "first_name" , desk: 6 , fill: "given-name" },
    { name: "last_name" , desk: 6 , fill: "family-name" },
    { name: "phone_number" , desk: 5 , type: "tel" , fill: "tel" },
    { name: "email_address" , desk: 7 , type: "email" , fill: "email" },
  ];
  static address = [
    { name: "street" , desk: 6 , fill: "street-address" },
    { name: "city" , desk: 3 , fill: "address-level2" },
    { name: "state" , desk: 1 , fill: "address-level1" },
    { name: "zipcode" , desk: 2 , fill: "postal-code" },
  ];
  static count = 0;

  // Paints the form into holder. family: the record to edit, or null.
  //
  // phone: on the family's own phone, which has no barcodes, and as many
  // children and pickup people as its code holds.
  constructor( holder , { family , phone = false } = {} ) {
    this.holder = holder;
    this.family = family || null;
    this.phone = phone;
    this.id = "family-form-" + ( FamilyForm.count += 1 );
    this.inputs = new Map();
    this.children = Dom.el( "div" );
    this.pickup = Dom.el( "div" );
    this.codes = Dom.el( "div" );
    const word = ( key ) => CheckinPieces.text( key );
    const adder = ( key , rows , add ) => {
      const button = CheckinPieces.button( word( key ) , () => {
        add();
        this.showFull();
        this.toNew( rows , button );
      } , { icon: "bi-plus-lg" , class: "btn-sm" , write: true , grows: true } );
      return button;
    };
    this.addChild = adder( "add_child" , this.children , () => this.childRow( {} ) );
    this.addPickup = adder( "add_pickup" , this.pickup , () => this.pickupRow( {} ) );
    this.addCode = adder( "add_barcode" , this.codes , () => this.codeRow( "" ) );

    const group = ( key , wide , ...inside ) => Dom.el( "fieldset" , { class: "checkin-group col-12 col-xl-" + wide , children: [ Dom.el( "legend" , { class: "form-label" , text: word( key ) } ) , ...inside ] } );
    const cells = ( part , fields ) => Dom.el( "div" , { class: "row g-2" , children: fields.map( ( field ) => this.input( part , field ) ) } );
    holder.replaceChildren( Dom.el( "div" , { class: "row g-3 mb-3" , children: [
      group( "field_parent_one" , 6 , cells( "parent_one" , FamilyForm.parent ) ),
      group( "field_parent_two" , 6 , cells( "parent_two" , FamilyForm.parent ) ),
      group( "field_children" , 12 , this.children , this.addChild ),
      group( "field_address" , 12 , cells( "address" , FamilyForm.address ) ),
      group( "field_pickup" , 6 , this.pickup , this.addPickup ),
      ...( phone ? [] : [ group( "field_barcodes" , 6 , this.codes , this.addCode ) ] ),
    ] } ) );
    this.fill( this.family || {} );
    // Only what someone changes by hand from here on counts as typed.
    this.start = this.text();
    this.before = this.sheet();
  }

  // On the desk, autocomplete is a word no browser knows: with "off" Chrome
  // still offers to save a typed address. The first parent's name is needed on
  // a new family; an old one may lack it.
  input( part , { name , desk , type = "text" , fill } ) {
    const id = this.id + "-" + part + "-" + name;
    const input = Dom.el( "input" , { class: "form-control" , attrs: { id: id , type: type , maxlength: "200" , autocomplete: this.phone ? ( part === "parent_two" ? "off" : fill ) : "checkin-family" } } );
    if ( part === "parent_one" && name.endsWith( "_name" ) && !this.family ) input.required = true;
    this.inputs.set( part + "." + name , input );
    return Dom.el( "div" , { class: "col-sm-6 col-xl-" + desk , children: [
      Dom.el( "label" , { class: "form-label" , text: CheckinPieces.text( "field_" + name ) , attrs: { for: id } } ),
      input,
    ] } );
  }

  // ---- rows: children, pickup people and barcodes -----------------------------

  // Into the row that button just added. The page stays where it is, unless
  // the row or the button under it is out of sight: then only as far as needed.
  toNew( rows , button ) {
    rows.lastElementChild.querySelector( "input" ).focus( { preventScroll: true } );
    Dom.reveal( button );
  }

  // One field of a row, with its label above it.
  cell( key , look , input ) {
    return Dom.el( "label" , { class: "checkin-cell " + look , children: [ Dom.el( "span" , { class: "small text-body-secondary" , text: CheckinPieces.text( key ) } ) , input ] } );
  }

  field( value , attrs = {} ) {
    const input = Dom.el( "input" , { class: "form-control" , attrs: { type: "text" , maxlength: "200" , autocomplete: this.phone ? "off" : "checkin-family" , ...attrs } } );
    input.value = value || "";
    return input;
  }

  remover( key , row ) {
    return CheckinPieces.button( "" , () => {
      row().remove();
      this.showFull();
    } , { icon: "bi-trash" , label: CheckinPieces.text( key ) , class: "btn-sm checkin-remove" , write: true } );
  }

  childRow( child ) {
    const first = this.field( child.first_name ) , last = this.field( child.last_name );
    const born = this.field( child.birth_date , { type: "date" , max: "9999-12-31" } );
    const age = this.field( child.age >= 0 ? child.age : "" , { type: "number" , min: "0" , max: "130" } );
    const sex = Dom.el( "select" , { class: "form-select" , children: [ "" , "female" , "male" ].map( ( each ) => Dom.el( "option" , { text: each ? CheckinPieces.text( each ) : "" , attrs: { value: each } } ) ) } );
    sex.value = child.sex || "";
    const notes = this.field( child.notes );
    // A birth date says the age.
    const told = () => {
      age.disabled = born.value !== "";
      if ( age.disabled ) age.value = "";
    };
    born.addEventListener( "input" , told );
    told();
    const row = Dom.el( "div" , { class: "checkin-row" , children: [
      this.cell( "field_first_name" , "checkin-cell-name" , first ),
      this.cell( "field_last_name" , "checkin-cell-name" , last ),
      this.cell( "field_birth_date" , "checkin-cell-date" , born ),
      this.cell( "field_age" , "checkin-cell-age" , age ),
      this.cell( "field_sex" , "checkin-cell-sex" , sex ),
      this.cell( "field_notes" , "checkin-cell-notes" , notes ),
      this.remover( "remove_child" , () => row ),
    ] } );
    const id = child.id || PhoneCode.newId();
    row.named = first;
    row.read = () => ( {
      ...child,
      id: id,
      first_name: first.value.trim(),
      last_name: last.value.trim(),
      birth_date: born.value,
      age: born.value ? child.age ?? -1 : /^\d+$/.test( age.value ) ? Math.min( Number( age.value ) , 130 ) : -1,
      sex: sex.value,
      notes: notes.value.trim(),
    } );
    row.blank = ( { first_name , last_name , birth_date , age: years , sex: said , notes: told } ) => ![ first_name , last_name , birth_date , said , told ].some( Boolean ) && years < 0;
    this.children.append( row );
  }

  pickupRow( person ) {
    const name = this.field( person.name ) , phone = this.field( person.phone_number , { type: "tel" } );
    const row = Dom.el( "div" , { class: "checkin-row" , children: [
      this.cell( "field_name" , "checkin-cell-name" , name ),
      this.cell( "field_phone_number" , "checkin-cell-phone" , phone ),
      this.remover( "remove_pickup" , () => row ),
    ] } );
    const id = person.id || PhoneCode.newId();
    row.named = name;
    row.read = () => ( { ...person , id: id , name: name.value.trim() , phone_number: phone.value.trim() } );
    row.blank = ( each ) => !each.name && !each.phone_number;
    this.pickup.append( row );
  }

  codeRow( code ) {
    const word = CheckinPieces.text( "barcode" );
    const input = Dom.el( "input" , { class: "form-control" , attrs: { type: "text" , autocomplete: "off" , spellcheck: "false" , maxlength: "200" , placeholder: word , "aria-label": word } } );
    input.value = code;
    const row = Dom.el( "div" , { class: "checkin-code-row" , children: [ input , CheckinPieces.button( "" , async () => {
      const typed = input.value.trim();
      if ( !typed || await Dom.confirm( CheckinPieces.text( "remove_barcode_confirm" , { barcode: typed } ) ) ) row.remove();
    } , { icon: "bi-trash" , label: CheckinPieces.text( "remove_barcode" ) , class: "btn-sm" , write: true } ) ] } );
    this.codes.append( row );
  }

  // A code for the desk holds only so many.
  showFull() {
    if ( !this.phone ) return;
    this.addChild.disabled = this.children.children.length >= PhoneCode.MOST_CHILDREN;
    this.addPickup.disabled = this.pickup.children.length >= PhoneCode.MOST_PICKUP;
  }

  // ---- filling and reading --------------------------------------------------

  static at( record , path ) {
    return path.split( "." ).reduce( ( value , name ) => ( value ? value[ name ] : undefined ) , record );
  }

  // Shows a whole family, or what a phone's code holds.
  fill( record ) {
    this.inputs.forEach( ( input , path ) => { input.value = FamilyForm.at( record , path ) || ""; } );
    [ this.children , this.pickup , this.codes ].forEach( ( rows ) => rows.replaceChildren() );
    ( record.children || [] ).forEach( ( child ) => this.childRow( child ) );
    // Somewhere to type the first one.
    if ( !this.children.children.length ) this.childRow( {} );
    ( record.pickup || [] ).forEach( ( person ) => this.pickupRow( person ) );
    ( record.barcodes || [] ).forEach( ( code ) => this.codeRow( code ) );
    this.showFull();
  }

  // The rows that say anything.
  rows( list ) {
    return Array.from( list.children , ( row ) => ( { row: row , value: row.read() } ) ).filter( ( { row , value } ) => !row.blank( value ) );
  }

  // The family as the form has it. What the form does not show stays as it was.
  read() {
    const record = structuredClone( this.family || {} );
    this.inputs.forEach( ( input , path ) => {
      const [ part , name ] = path.split( "." );
      record[ part ] = { ...record[ part ] , [ name ]: input.value.trim() };
    } );
    record.children = this.rows( this.children ).map( ( { value } ) => value );
    record.pickup = this.rows( this.pickup ).map( ( { value } ) => value );
    if ( !this.phone ) record.barcodes = Array.from( this.codes.querySelectorAll( "input" ) , ( input ) => CheckinScreens.desk.barcodeIn( input.value ) ).filter( Boolean );
    return record;
  }

  // The same as a sheet (phone_code.js), and what of it is different from when
  // the form opened.
  sheet() { return PhoneCode.sheet( this.read() ); }
  changes() { return PhoneCode.changes( this.before , this.sheet() ); }

  text() { return JSON.stringify( this.read() ); }
  changed() { return this.text() !== this.start; }

  // Marks each name that is missing, and answers whether none is.
  valid() {
    const missing = Array.from( this.inputs.values() ).filter( ( input ) => input.required && input.value.trim() === "" );
    [ this.children , this.pickup ].forEach( ( list ) => this.rows( list ).forEach( ( { row } ) => { if ( row.named.value.trim() === "" ) missing.push( row.named ); } ) );
    missing.forEach( ( input ) => Dom.fieldError( input , CheckinPieces.text( "name_needed" ) ) );
    if ( missing.length ) missing[ 0 ].focus();
    return missing.length === 0;
  }

  focus() { this.inputs.get( "parent_one.first_name" ).focus(); }
}
