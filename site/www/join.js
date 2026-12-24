// The page with the form (family_form.js): signing up before a first visit,
// which makes a code for the desk, or with a family's link, changing what the
// check-in has.
const Join = {
	async start() {
		await Phone.start();
		if ( !Phone.key ) return Phone.notice( "no_form" );
		this.editing = Phone.get( "link" ) !== "";
		// Only a barcode: the desk has their details, and this phone has none.
		if ( !this.editing && Phone.get( "pass" ) ) return window.location.replace( "/" );
		const found = await Phone.load() , known = Phone.read( "known" );
		if ( this.editing && !known ) return Phone.notice( found === "gone" ? "link_gone" : "link_offline" );
		const { sheet = {} } = Phone.read( "draft" ) || {};
		if ( this.editing ) this.form = new FamilyForm( Dom.get( "form" ) , { phone: true , family: PhoneCode.record( { ...known.sheet , ...sheet } ) } );
		else {
			this.form = new FamilyForm( Dom.get( "form" ) , { phone: true } );
			this.form.fill( PhoneCode.record( sheet ) );
		}
		Dom.text( Dom.get( "form-title" ) , Phone.text( this.editing ? "edit" : "sign_up" ) );
		Dom.text( Dom.get( "form-body" ) , Phone.text( this.editing ? "link_edit_body" : "sign_up_body" ) );
		Dom.show( Dom.get( "form-card" ) , true );
		Dom.onPress( Dom.get( "form-save" ) , () => this.save() );
	},

	async save() {
		if ( !this.form.valid() ) return;
		const sheet = this.form.sheet();
		try {
			if ( this.editing ) await Phone.propose( PhoneCode.changes( Phone.read( "known" ).sheet , sheet ) );
			else await Phone.signUp( sheet );
		} catch ( error ) {
			Phone.notice( "failed" );
			window.scrollTo( 0 , 0 );
			return;
		}
		window.location.href = "/";
	},
};
Join.start();
