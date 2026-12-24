// Syncing this computer with the hosted app, on the Sync screen: offline mode or
// not, where the hosted app is, and merging what was changed in both places.
// The program on this computer does the syncing (server/upstream); it cannot
// open a record, so the merging is done here, by any unlocked browser.
const CheckinHosted = {
	// GET /api/checkin/sync, or null before its first answer.
	now: null,
	typing: false,
	// The internet being away for less than this is nothing to look at.
	quietMs: 24 * 60 * 60 * 1000,

	init() {
		const form = Dom.get( "sync-hosted" );
		Dom.onSubmit( form , ( event ) => this.onSave( event ) );
		form.addEventListener( "input" , () => { this.typing = true; this.paintForm(); } );
		Changes.watch( "sync" , { refresh: () => this.refresh() } );
	},

	// Whether an admin has something to switch here at all: not in the hosted app.
	get local() { return Boolean( this.now ) && this.now.mode !== "hosted"; },
	get offline() { return Boolean( this.now ) && this.now.mode === "offline"; },
	get on() { return Boolean( this.now ) && this.now.mode === "on"; },
	// On, as a new install is, but nobody has said where the hosted app is.
	get unconnected() { return this.on && !this.now.has_key; },

	async refresh() {
		let now;
		try {
			now = await Api.checkinSync();
		} catch ( error ) {
			return;
		}
		this.now = now;
		// It may just have taken the hosted app's key.
		if ( now.has_key && Checkin.setup && !Checkin.setup.ready ) await Checkin.refreshSetup();
		this.paint();
		if ( now.held ) this.merge();
	},

	// One word for how things stand between the two, or "" in the hosted app.
	standing() {
		if ( !this.local ) return "";
		if ( this.offline ) return "offline_mode";
		if ( this.now.problem ) return "problem";
		if ( this.unconnected ) return "unconnected";
		return this.now.unsent || this.now.held || !this.now.last_sync ? "syncing" : "synced";
	},

	overdue( last ) {
		return !last || Date.now() - new Date( last ) > this.quietMs;
	},

	// Whether someone should look at it.
	attention() {
		if ( !this.on || !this.now.problem ) return false;
		if ( ![ "sync_unreachable" , "sync_busy" ].includes( this.now.problem ) ) return true;
		return this.overdue( this.now.last_sync );
	},

	paint() {
		Dom.show( Dom.get( "sync-hosted-card" ) , this.local && App.isAdmin( Checkin.me ) );
		if ( this.local && !this.typing ) {
			Dom.get( "sync-hosted-on" ).checked = this.on;
			Dom.get( "sync-hosted-address" ).value = this.now.address;
		}
		this.paintForm();
		if ( Checkin.state === "no_key" ) Checkin.paint();
		else Checkin.paintStatus();
	},

	paintForm() {
		const on = Dom.get( "sync-hosted-on" ).checked;
		const saved = Boolean( this.now ) && this.now.has_key && Dom.get( "sync-hosted-address" ).value.trim() === this.now.address;
		Dom.show( Dom.get( "sync-hosted-fields" ) , on );
		Dom.get( "sync-hosted-address" ).required = on;
		Dom.get( "sync-hosted-key" ).required = on && !saved;
		Dom.get( "sync-hosted-key" ).placeholder = saved ? I18n.get( "checkin.hosted_key_saved" ) : "";
	},

	async onSave( event ) {
		event.preventDefault();
		const key = Dom.get( "sync-hosted-key" );
		this.now = await Api.saveCheckinSync( Dom.get( "sync-hosted-on" ).checked , Dom.get( "sync-hosted-address" ).value.trim() , key.value.trim() );
		key.value = "";
		this.typing = false;
		this.paint();
		Dom.toast( I18n.get( this.on ? "checkin.hosted_switched_on" : "checkin.hosted_switched_off" ) );
	},

	// Once across every tab, or two would each note what the merge dropped.
	async merge() {
		const store = Checkin.store;
		if ( !store || this.merging || Checkin.me.role === "viewer" ) return;
		this.merging = true;
		try {
			const work = () => store.mergeHeld();
			if ( navigator.locks ) await navigator.locks.request( "checkin-held" , work );
			else await work();
			await Checkin.refreshSync();
		} catch ( error ) {
			// They stay held, and the next unlock or change tries again.
			console.warn( "[checkin] could not merge what was changed in both places:" , error.code || error.message );
		} finally {
			this.merging = false;
		}
	},
};
