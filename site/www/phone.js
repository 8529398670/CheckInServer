// What this phone keeps of a family: their own link, only their barcode, or
// what they typed to sign up. None of it can be read by the website's server:
// it gets the barcode and the encrypted sign-up back for cookies (site/keep.go),
// and what a link holds, sealed with a key it does not get.
const Phone = {
	KEYS: {
		// Their barcode number.
		pass: "checkin-pass",
		// A sign-up, encrypted for the desk.
		code: "checkin-code",
		// The secret of the family's link (PhoneCode.linkSecret). With it the
		// check-in app keeps what they may see and what they changed.
		link: "checkin-link",
		// What the sign-up says, to go on editing it: { sheet , edit , sign_up }.
		// With a link, what they changed: { sheet , edit , unsent , after }. after:
		// the change before it that did get there, while this one is unsent.
		draft: "checkin-draft",
		// With a link, their details as the check-in has them: { sheet }.
		known: "checkin-known",
		// Whether it last showed the QR code or the barcode.
		shown: "checkin-shown",
	},
	// For this visit, in a browser that keeps nothing.
	memory: {},

	// The website key, or "" without one, when there is no form.
	key: document.querySelector( 'meta[name="website-key"]' ).content,

	get( name ) {
		const key = this.KEYS[ name ];
		let found = this.memory[ key ];
		// Set or removed on this page, whatever the cookie says.
		if ( found !== undefined ) return found;
		try { found = window.localStorage.getItem( key ); } catch ( error ) { /* keeps nothing */ }
		if ( !found && [ "pass" , "code" ].includes( name ) ) found = this.cookie( key );
		return found || "";
	},

	set( name , value ) {
		const key = this.KEYS[ name ];
		this.memory[ key ] = value;
		// Not left to the server, which a phone without a signal cannot ask.
		if ( !value ) document.cookie = key + "=; Max-Age=0; Path=/; Secure; SameSite=Strict";
		try {
			if ( value ) window.localStorage.setItem( key , value );
			else window.localStorage.removeItem( key );
		} catch ( error ) { /* for this visit */ }
	},

	read( name ) {
		try { return JSON.parse( this.get( name ) ); } catch ( error ) { return null; }
	},

	write( name , value ) { this.set( name , value ? JSON.stringify( value ) : "" ); },

	cookie( key ) {
		const [ , value ] = new RegExp( "(?:^|; )" + key + "=([A-Za-z0-9-]+)" ).exec( document.cookie ) || [];
		return value || "";
	},

	// Asks the server to set the cookies again, for another 400 days.
	async keep() {
		const pass = this.get( "pass" ) , code = this.get( "code" );
		if ( !pass && !code ) return;
		try {
			await fetch( "/keep" , { method: "POST" , headers: { "Content-Type": "application/json" } , body: JSON.stringify( { pass: pass , code: code } ) , keepalive: true } );
		} catch ( error ) { /* offline: next time */ }
	},

	forget() {
		Object.keys( this.KEYS ).forEach( ( name ) => this.set( name , "" ) );
	},

	// Takes a scanned pass out of the address: /#.<secret> or /#<barcode>.
	// Answers whether it could be read; null without one.
	take() {
		let text = window.location.hash.slice( 1 );
		if ( !text ) return null;
		window.history.replaceState( null , "" , "/" );
		try { text = decodeURIComponent( text ).trim(); } catch ( error ) { return false; }
		const secret = text.startsWith( "." ) ? text.slice( 1 ).toUpperCase() : "";
		const [ barcode = "" ] = /^[A-Za-z0-9-]{1,32}$/.exec( text ) || [];
		if ( secret && !PhoneCode.SECRET.test( secret ) || !secret && !barcode ) return false;
		// This phone is now theirs, whoever's it was.
		if ( secret && secret !== this.get( "link" ) || barcode && barcode !== this.get( "pass" ) ) {
			this.forget();
			if ( secret ) this.set( "link" , secret );
			else this.set( "pass" , barcode );
		}
		return true;
	},

	// ---- a link's own ---------------------------------------------------------

	// How long to wait for the server.
	WAIT_MS: 8000,

	// Asks the server: { status , reply }. Throws without an answer of its own,
	// as from a hotel's sign-in page.
	async ask( id , body ) {
		const how = body ? { method: "POST" , headers: { "Content-Type": "application/json" } , body: JSON.stringify( body ) } : {};
		const response = await fetch( "/link/" + id , { ...how , cache: "no-store" , signal: AbortSignal.timeout( this.WAIT_MS ) } );
		const reply = await response.json();
		if ( !response.ok && !( response.status === 404 && reply.error ) ) throw new Error( "unavailable" );
		return { status: response.status , reply: reply };
	},

	// Gets what the link holds, and sends what did not get there before. Answers
	// "gone" when it opens nothing, "offline" without an answer, or "".
	async load() {
		const secret = this.get( "link" );
		if ( !secret ) return "";
		const keys = await PhoneCode.linkKeys( secret );
		let card , theirs = null;
		try {
			const { status , reply } = await this.ask( keys.id );
			if ( status === 404 ) {
				[ "known" , "draft" ].forEach( ( name ) => this.set( name , "" ) );
				return "gone";
			}
			card = await PhoneCode.openCard( keys , reply.card );
			if ( reply.edit ) theirs = await PhoneCode.openEdit( keys , reply.edit ).catch( () => null );
		} catch ( error ) {
			return "offline";
		}
		this.set( "pass" , card.barcode );
		this.write( "known" , { sheet: card.sheet } );
		// What the desk answered is done.
		if ( theirs && theirs.edit === card.edit ) theirs = null;
		const draft = this.read( "draft" );
		if ( !draft || !draft.unsent || draft.edit === card.edit ) {
			this.write( "draft" , theirs && { sheet: theirs.sheet , edit: theirs.edit } );
			return "";
		}
		// Another phone of theirs changed something meanwhile: both are kept.
		if ( theirs && ![ draft.edit , draft.after ].includes( theirs.edit ) ) this.write( "draft" , { ...draft , sheet: { ...theirs.sheet , ...draft.sheet } , after: theirs.edit } );
		await this.send();
		return "";
	},

	// Sends the draft. Without an answer it stays unsent, for the next load.
	async send() {
		const { sheet , edit } = this.read( "draft" );
		const keys = await PhoneCode.linkKeys( this.get( "link" ) );
		const nothing = !Object.keys( sheet ).length;
		try {
			const { status } = await this.ask( keys.id , { edit: nothing ? "" : await PhoneCode.sealEdit( keys , { sheet: sheet , edit: edit } ) } );
			if ( status === 404 ) return;
		} catch ( error ) {
			return;
		}
		this.write( "draft" , nothing ? null : { sheet: sheet , edit: edit } );
	},

	// ---- how the QR codes look (look.js) --------------------------------------

	LOOK: "checkin-look",

	// As it was the last time, for a phone without a signal.
	look() {
		let kept = null;
		try { kept = JSON.parse( window.localStorage.getItem( this.LOOK ) ); } catch ( error ) { /* the default */ }
		return CheckinLook.read( kept );
	},

	// As the admins have it now, or as it was without an answer.
	async askLook() {
		try {
			const response = await fetch( "/look" , { cache: "no-store" , signal: AbortSignal.timeout( this.WAIT_MS ) } );
			const { look } = await response.json();
			if ( !response.ok || typeof look !== "string" ) return this.look();
			const read = CheckinLook.read( look ? JSON.parse( look ) : null );
			try { window.localStorage.setItem( this.LOOK , JSON.stringify( read ) ); } catch ( error ) { /* for this visit */ }
			return read;
		} catch ( error ) {
			return this.look();
		}
	},

	// ---- what the form makes --------------------------------------------------

	// The code goes on working as theirs after they are registered, because the
	// desk keeps sign_up with the family.
	async signUp( sheet ) {
		const { sign_up = PhoneCode.newId() } = this.read( "draft" ) || {};
		const edit = PhoneCode.newId();
		this.set( "code" , await PhoneCode.seal( { sheet: PhoneCode.filled( sheet ) , edit: edit , sign_up: sign_up } , this.key ) );
		this.write( "draft" , { sheet: sheet , edit: edit , sign_up: sign_up } );
		await this.keep();
	},

	// sheet: only what is different from what the check-in has. Each change has
	// an id of its own, so that the desk asks about it once.
	async propose( sheet ) {
		const { unsent , after , edit: last } = this.read( "draft" ) || {};
		this.write( "draft" , { sheet: sheet , edit: PhoneCode.newId() , unsent: true , after: unsent ? after : last } );
		await this.send();
	},

	// ---- the page -------------------------------------------------------------

	text( key ) { return I18n.get( "site." + key ); },

	// The service worker keeps these pages on the phone, so the code opens
	// without a signal.
	async start() {
		if ( "serviceWorker" in navigator ) navigator.serviceWorker.register( "/sw.js" ).catch( () => {} );
		await I18n.load();
		I18n.apply();
	},

	notice( key ) {
		Dom.text( Dom.get( "notice" ) , this.text( key ) );
		Dom.show( Dom.get( "notice" ) , true );
	},
};
