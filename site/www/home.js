// The first page: this family's code, and the calendar under it.
const Home = {
	async start() {
		await Phone.start();
		if ( Phone.take() === false ) Phone.notice( "bad_link" );
		Dom.get( "tab-qr" ).addEventListener( "click" , () => this.show( "qr" ) );
		Dom.get( "tab-barcode" ).addEventListener( "click" , () => this.show( "barcode" ) );
		Dom.onPress( Dom.get( "save-picture" ) , () => this.save() );
		Dom.onPress( Dom.get( "forget" ) , () => {
			if ( !window.confirm( Phone.text( "forget_confirm" ) ) ) return;
			Phone.forget();
			this.paint();
		} );
		await CheckinPass.use( Phone.look() );
		this.paint();
		Phone.askLook().then( async ( look ) => {
			if ( JSON.stringify( look ) === CheckinPass.using ) return;
			await CheckinPass.use( look );
			this.paint();
		} );
		const found = await Phone.load();
		if ( Phone.get( "link" ) ) this.paint();
		if ( found === "gone" ) Phone.notice( "link_gone" );
		if ( found === "offline" && !Phone.read( "known" ) ) Phone.notice( "link_offline" );
		Phone.keep();
		// Another link opened in this tab changes only what is after the "#".
		window.addEventListener( "hashchange" , () => window.location.reload() );
	},

	paint() {
		const link = Phone.get( "link" ) , pass = Phone.get( "pass" ) , code = Phone.get( "code" );
		this.pass = pass;
		this.data = CheckinPass.code( { site: link ? window.location.origin : "" , secret: link , barcode: pass } ) || code;
		Dom.show( Dom.get( "mine" ) , this.data !== "" );
		Dom.show( Dom.get( "nothing" ) , this.data === "" );
		Dom.show( Dom.get( "sign-up" ) , Phone.key !== "" );
		if ( !this.data ) return;
		const theirs = Boolean( pass || link ) , draft = Phone.read( "draft" );
		Dom.text( Dom.get( "mine-title" ) , Phone.text( theirs ? "my_code" : "my_sign_up" ) );
		Dom.text( Dom.get( "mine-waiting" ) , theirs ? Phone.text( draft && draft.unsent ? "link_unsent" : "link_saved" ) : Phone.text( "sign_up_waiting" ) );
		Dom.show( Dom.get( "mine-waiting" ) , !theirs || Boolean( link && draft ) );
		Dom.show( Dom.get( "mine-tabs" ) , pass !== "" );
		Dom.text( Dom.get( "edit" ) , Phone.text( theirs ? "edit" : "edit_sign_up" ) );
		// With a link there is nothing to edit until it was loaded once.
		Dom.show( Dom.get( "edit" ) , Phone.key !== "" && ( link ? Phone.read( "known" ) !== null : !pass ) );
		this.show( pass && Phone.get( "shown" ) === "barcode" ? "barcode" : "qr" );
	},

	show( as ) {
		const bars = as === "barcode";
		Phone.set( "shown" , as );
		[ [ "tab-qr" , !bars ] , [ "tab-barcode" , bars ] ].forEach( ( [ id , on ] ) => {
			Dom.get( id ).classList.toggle( "active" , on );
			Dom.get( id ).setAttribute( "aria-pressed" , String( on ) );
		} );
		const holder = Dom.get( "mine-code" );
		if ( bars ) holder.replaceChildren( this.bars( this.pass ) );
		else CheckinPass.paint( holder , this.data , Math.min( 340 , document.documentElement.clientWidth - 72 ) );
		Dom.text( Dom.get( "mine-number" ) , this.pass );
		Dom.show( Dom.get( "mine-number" ) , bars );
	},

	// The striped barcode, with the white a scanner needs at both ends.
	bars( barcode ) {
		const node = ( name , attrs ) => {
			const made = document.createElementNS( "http://www.w3.org/2000/svg" , name );
			Object.entries( attrs ).forEach( ( [ key , value ] ) => made.setAttribute( key , value ) );
			return made;
		};
		const { path , across } = CheckinPrintPage.bars( barcode );
		const svg = node( "svg" , { viewBox: "-10 0 " + ( across + 20 ) + " 10" , preserveAspectRatio: "none" , role: "img" , "aria-label": barcode , class: "site-bars" } );
		svg.append( node( "path" , { d: path } ) );
		return svg;
	},

	// A picture of it, with the logo or the name over the code, to the phone's
	// own share sheet, or as a download where there is none.
	async save() {
		const canvas = Dom.el( "canvas" );
		canvas.width = 900;
		canvas.height = this.pass ? 1260 : 1160;
		const context = canvas.getContext( "2d" );
		context.fillStyle = "#ffffff";
		context.fillRect( 0 , 0 , canvas.width , canvas.height );
		context.fillStyle = "#212529";
		context.textAlign = "center";
		const logo = document.querySelector( ".site-head img" );
		if ( logo && logo.naturalWidth ) {
			const scale = Math.min( 700 / logo.naturalWidth , 230 / logo.naturalHeight );
			const wide = logo.naturalWidth * scale;
			context.drawImage( logo , ( canvas.width - wide ) / 2 , 35 , wide , logo.naturalHeight * scale );
		} else {
			context.font = "700 72px system-ui, sans-serif";
			context.fillText( document.title , canvas.width / 2 , 180 , 840 );
		}
		const code = CheckinPass.canvas( this.data , 780 );
		context.drawImage( code , Math.round( ( canvas.width - code.width ) / 2 ) , 300 + Math.round( ( 780 - code.height ) / 2 ) );
		if ( this.pass ) {
			context.font = "600 52px ui-monospace, Menlo, Consolas, monospace";
			context.fillText( this.pass , canvas.width / 2 , 1180 , 840 );
		}
		const picture = await new Promise( ( resolve ) => canvas.toBlob( resolve , "image/png" ) );
		const file = new File( [ picture ] , "check-in.png" , { type: "image/png" } );
		if ( navigator.canShare && navigator.canShare( { files: [ file ] } ) && navigator.maxTouchPoints > 0 ) {
			try {
				await navigator.share( { files: [ file ] } );
				return;
			} catch ( error ) {
				if ( error.name === "AbortError" ) return;
			}
		}
		const link = Dom.el( "a" , { attrs: { href: URL.createObjectURL( picture ) , download: file.name } } );
		document.body.append( link );
		link.click();
		link.remove();
	},
};
Home.start();
