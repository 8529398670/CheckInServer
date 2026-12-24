// Registering a family away from the desk. The check-in screen has the same
// form (family_form.js).
const CheckinNewFamily = CheckinScreens.add( {
  view: "new-family",
  form: null,
  // The id of the family that was just added.
  made: "",

  init() {
    Dom.onPress( Dom.get( "new-family-create" ) , () => this.create() );
    Dom.get( "new-family-check-in" ).addEventListener( "click" , () => CheckinScreens.go( "check-in" , { family: this.made } ) );
    Dom.get( "new-family-edit" ).addEventListener( "click" , () => CheckinScreens.go( "families" , { family: this.made } ) );
    Dom.get( "new-family-another" ).addEventListener( "click" , () => this.blank() );
    CheckinPass.toggle( Dom.get( "new-family-pass-button" ) , Dom.get( "new-family-pass" ) , () => CheckinScreens.desk.pass( this.made ) );
  },

  open() {
    if ( this.form && this.form.changed() ) return;
    this.blank();
  },

  blank() {
    this.clear();
    this.form = new FamilyForm( Dom.get( "new-family-form" ) );
    Dom.show( Dom.get( "new-family-panel" ) , true );
    this.form.focus();
  },

  refresh() {},

  clear() {
    this.form = null;
    this.made = "";
    Dom.show( Dom.get( "new-family-panel" ) , false );
    Dom.show( Dom.get( "new-family-done" ) , false );
    CheckinPass.hide( Dom.get( "new-family-pass-button" ) , Dom.get( "new-family-pass" ) );
    [ "new-family-form" , "new-family-name" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
  },

  editing() { return this.form !== null && this.form.changed(); },

  async create() {
    const { desk } = CheckinScreens;
    if ( !this.form.valid() ) return;
    const entered = this.form.read();
    const id = DocsCrypto.newId();
    if ( !await CheckinScreens.save( "undo_add" , () => desk.register( entered , id ) , CheckinScreens.admin ? () => desk.remove( id ) : null ) ) return;
    if ( CheckinScreens.desk !== desk ) return;
    this.clear();
    this.made = id;
    Dom.text( Dom.get( "new-family-name" ) , CheckinScreens.text( "created_heading" , { name: desk.family( id ).name } ) );
    Dom.show( Dom.get( "new-family-done" ) , true );
    // The form was longer: without this the page stays below what took its place.
    Dom.reveal( Dom.get( "new-family-done" ) );
    Dom.get( "new-family-check-in" ).focus( { preventScroll: true } );
  },
} );
