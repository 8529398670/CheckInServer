// What the app does, as operations the screens call: look families up,
// register and edit them, check them in, the history, the settings and the
// spreadsheets. Every rule of a save is applied here, whichever screen it
// came from.
//
// Looking things up answers at once, from memory. A save answers once it is
// in the offline copy, sent or not, and what is in memory knows it by then.
// All of it works offline but merging families.

class CheckinDesk {
  // store: an open CheckinStore. who: the name on the account, for check-ins on
  // a computer without one. kept: where this computer's own settings live, instead
  // of localStorage. links: whether the server passes families' links on to the
  // website (GET /api/me).
  constructor( { store , who = "" , kept , links = false } ) {
    this.store = store;
    this.who = who;
    this.kept = kept || window.localStorage;
    this.index = new CheckinIndex( {} );
    this.broken = 0;
    // The website key's { public , private }, or null before an admin
    // entered it (setWebsiteKey).
    this.websiteKey = null;
    this.reachable = links;
    this.reading = Promise.resolve();
    // Families' own links: secret -> family id, what was worked out
    // for them before, and the changes families sent through them that nobody
    // answered yet: family id -> [ what readEdit gives ].
    this.links = new Map();
    this.secrets = new Map();
    this.linkKeys = new Map();
    this.waiting = new Map();
    this.sharing = null;
    // The codes given out here today.
    this.given = { day: "" , codes: new Set() };
    // Family id -> when it was last checked in here.
    this.checkedIn = new Map();
  }

  // The app's time now, by the server's clock.
  now() { return new Date( CheckinClock.now() ).toISOString(); }
  today() { return CheckinDays.key( this.now() , this.index.zone ); }

  // Reads the offline copy again. One at a time, so an older reading never
  // replaces a newer one.
  refresh() {
    const read = this.reading.then( async () => {
      const [ families , visits , settings ] = await Promise.all( [ "families" , "visits" , "settings" ].map( ( name ) => this.store.list( name ) ) );
      this.index = new CheckinIndex( { families: families.records , visits: visits.records , values: this.valuesOf( settings.records ) } );
      const key = settings.records.find( ( record ) => record.id === CheckinDesk.WEBSITE_KEY );
      this.websiteKey = key && key.data ? key.data.value : null;
      this.broken = this.index.broken + [ families , visits , settings ].reduce( ( sum , each ) => sum + each.broken , 0 );
      await this.readLinks();
    } );
    this.reading = read.catch( () => {} );
    return read;
  }

  found( id ) {
    const family = this.index.family( id );
    if ( !family ) throw CheckinRules.fail( "checkin_gone" );
    return family;
  }

  // ---- looking up -----------------------------------------------------------

  family( id ) {
    return this.index.familyView( this.found( id ).id );
  }

  search( query , limit = 25 ) {
    return this.index.search( query , limit ).map( ( family ) => this.index.summary( family ) );
  }

  // The families who were here last.
  recent( limit = 25 ) {
    return this.index.recent( limit ).map( ( row ) => this.index.summary( row.family ) );
  }

  // Every family whose last visit was today.
  hereToday() {
    const today = this.today();
    return this.index.recent().filter( ( row ) => row.last.data.day === today ).map( ( row ) => this.index.summary( row.family ) );
  }

  // Every family, by name.
  everyone() {
    return Array.from( this.index.families.values() ).sort( ( a , b ) => CheckinText.order( a.name , b.name ) || CheckinText.order( a.id , b.id ) ).map( ( family ) => this.index.summary( family ) );
  }

  similar( id ) {
    this.found( id );
    return this.index.similar( id ).map( ( family ) => this.index.summary( family ) );
  }

  // Groups of families that look like one: [ { members } ].
  duplicates() {
    return this.index.duplicates().map( ( group ) => ( { members: group.map( ( { family , reasons } ) => ( {
      ...this.index.summary( family ),
      parents: CheckinRules.parents( family.data ),
      address: family.data.address,
      registered: this.index.moment( family.data.created_at ),
      reasons: reasons,
    } ) ) } ) );
  }

  barcodes() { return this.index.barcodeRows(); }

  // What was typed or scanned where a barcode goes: of a pass link, its barcode.
  barcodeIn( text ) {
    const secret = CheckinPass.secret( text.trim() );
    const family = secret && this.byLink( secret );
    if ( secret ) return family ? family.data.barcodes[ 0 ] : "";
    return CheckinPass.typed( text );
  }

  // One row for each day, newest first: { day , date , families , children }.
  days() {
    return this.index.days().map( ( row ) => ( { ...row , date: CheckinDays.label( row.day ) } ) );
  }

  // A day as the screens write it, or 2026-06-27.
  dayOf( text ) {
    const day = CheckinDays.parse( text );
    if ( !day ) throw CheckinRules.fail( "checkin_bad_day" );
    return day;
  }

  // One day's check-ins, oldest first, with who was here for the first time.
  day( text ) {
    const day = this.dayOf( text );
    const visits = this.index.day( day );
    // The first time this family was here.
    const first = ( visit ) => this.index.visitsOf( visit.data.family_id )[ 0 ] === visit;
    return { day: day , date: CheckinDays.label( day ) , visits: visits.map( ( visit ) => ( { ...this.index.visitView( visit ) , first_visit: first( visit ) } ) ) };
  }

  // ---- families -------------------------------------------------------------

  about() {
    return { now: this.now() , taken: ( code ) => this.index.barcodeTaken( code ) , threshold: this.index.values.similarity_threshold };
  }

  async register( input , id = DocsCrypto.newId() ) {
    const about = this.about();
    await this.store.create( "families" , CheckinRules.prepare( { ...input , created_at: about.now } , null , about ) , id );
    await this.refresh();
    return this.family( id );
  }

  // Saves an edit. loaded is the record as the form got it and edited as the
  // form left it: only what differs between them is saved, so a form that was
  // open for a while does not undo what someone else changed meanwhile.
  async update( id , loaded , edited ) {
    const { id: at } = this.found( id );
    const before = CheckinRules.family( loaded ) , after = CheckinRules.family( edited );
    await this.store.edit( "families" , at , ( now ) => {
      const current = CheckinRules.family( now );
      const merged = DocsSync.mergeFields( { base: before , mine: after , theirs: current , clashes: [] } );
      // A screen is not shown when the family registered.
      return CheckinRules.prepare( { ...merged , created_at: current.created_at } , current , this.about() );
    } );
    await this.refresh();
    return this.family( at );
  }

  // ---- what comes from and goes to a family's phone (phone_code.js) ----------

  // What a scanned code holds: { sheet , edit , sign_up }.
  readCode( text ) { return PhoneCode.open( text , this.websiteKey ); }

  // The family that signed up with this code before, or null.
  signedUp( { sign_up } ) {
    return ( sign_up && Array.from( this.index.families.values() ).find( ( { data } ) => data.sign_up === sign_up ) ) || null;
  }

  // What would change if a code were accepted: a sheet. Nothing, when somebody
  // answered for that code before.
  phoneChanges( id , { sheet , edit } ) {
    const { data } = this.found( id );
    return ( data.phone_edits || [] ).includes( edit ) ? {} : PhoneCode.changes( PhoneCode.sheet( data ) , sheet );
  }

  // Saves the changes that were accepted, by their paths, and remembers that all
  // of them were answered: the others are not asked about again. Answers the
  // record before and after, for update to take it back.
  async answerPhone( id , code , accepted ) {
    const before = this.found( id ).data;
    const changes = Object.fromEntries( Object.entries( this.phoneChanges( id , code ) ).filter( ( [ path ] ) => accepted.includes( path ) ) );
    const after = PhoneCode.record( changes , before );
    after.phone_edits = [ ...( before.phone_edits || [] ) , ...( code.edit ? [ code.edit ] : [] ) ].slice( -10 );
    return { before: before , after: ( await this.update( id , before , after ) ).record };
  }

  // The change from a phone that was answered last, or "".
  static answered( { data } ) {
    return ( data.phone_edits || [] ).slice( -1 )[ 0 ] || "";
  }

  // What a family's pass is drawn from (CheckinPass.code).
  async pass( id ) {
    const family = this.found( id );
    return {
      site: this.index.values[ "site.public_url" ],
      barcode: family.data.barcodes[ 0 ] || "",
      secret: this.linking() ? await this.secretOf( CheckinDesk.linksOf( family )[ 0 ] ) : "",
    };
  }

  // ---- families' own links (phone_code.js) -----------------------------------

  // Whether families can see and change their details on the website.
  linking() {
    return this.reachable && this.index.values[ "site.public_url" ] !== "" && this.websiteKey !== null;
  }

  // What a family's links were made from: { id , round }, their own first, then
  // those of the families merged into them.
  static linksOf( { id , data } ) {
    return [ { id: id , round: CheckinRules.whole( data.link_round ) } , ...( Array.isArray( data.merged_links ) ? data.merged_links : [] ) ];
  }

  // Always the same for one family and round, so it is worked out once.
  secretOf( { id , round } ) {
    const made = [ this.websiteKey.private , id , round ].join( "\n" );
    if ( !this.secrets.has( made ) ) this.secrets.set( made , PhoneCode.linkSecret( this.websiteKey.private , id , round ) );
    return this.secrets.get( made );
  }

  keysOf( secret ) {
    if ( !this.linkKeys.has( secret ) ) this.linkKeys.set( secret , PhoneCode.linkKeys( secret ) );
    return this.linkKeys.get( secret );
  }

  // The family a link belongs to, or null. It works offline.
  byLink( secret ) { return this.links.has( secret ) ? this.index.family( this.links.get( secret ) ) : null; }

  async readLinks() {
    const families = this.websiteKey ? Array.from( this.index.families.values() ) : [];
    this.links = new Map( await Promise.all( families.flatMap( ( family ) => CheckinDesk.linksOf( family ).map( async ( each ) => [ await this.secretOf( each ) , family.id ] ) ) ) );
    await this.readWaiting();
  }

  // Opens the changes that the last look at the server found. Answers those by
  // the id of their link; one that does not open is left out.
  async readWaiting() {
    const held = await this.store.heldEdits();
    const opened = new Map() , waiting = new Map();
    if ( held.length && this.websiteKey ) {
      const known = new Map( await Promise.all( Array.from( this.links , async ( [ secret , id ] ) => {
        const keys = await this.keysOf( secret );
        return [ keys.id , { keys: keys , family: id } ];
      } ) ) );
      for ( const { id , edit } of held ) {
        const at = known.get( id );
        const found = at && await PhoneCode.openEdit( at.keys , edit ).catch( () => null );
        if ( !found ) continue;
        opened.set( id , found );
        waiting.set( at.family , ( waiting.get( at.family ) || [] ).concat( { ...found , link: true } ) );
      }
    }
    this.waiting = waiting;
    return opened;
  }

  // The changes a family sent that still are to be answered, as phoneChanges
  // and answerPhone take them, or null.
  waitingEdit( id ) {
    return ( this.waiting.get( id ) || [] ).find( ( each ) => Object.keys( this.phoneChanges( id , each ) ).length ) || null;
  }

  // Fetches what families sent, and gives the website their info as it is now.
  // write: false for a viewer, who only looks. admin: whether this is one, who
  // also gives it the look of the QR codes. Once at a time.
  shareLinks( write = true , admin = false ) {
    if ( !this.sharing ) this.sharing = this.shareNow( write , admin ).finally( () => { this.sharing = null; } );
    return this.sharing;
  }

  async shareNow( write , admin ) {
    if ( !this.websiteKey || !this.reachable ) return;
    // The list first: a family whose link is in it is then surely among the
    // records fetched after it.
    const { links: rows , look: shown } = await this.store.client.api.get( "/api/links" );
    await this.store.sync.sync();
    const { state , pending , refused } = await this.store.sync.status();
    await this.store.holdEdits( rows.filter( ( { edit } ) => edit ).map( ( { id , edit } ) => ( { id: id , edit: edit } ) ) );
    await this.refresh();
    // A computer that is behind would put old info back.
    if ( !write || state !== "idle" || pending > refused ) return;
    // An app from before there were looks has no answer for it.
    const look = JSON.stringify( CheckinLook.of( this.index.values ) );
    if ( admin && typeof shown === "string" && shown !== look ) await this.store.client.api.post( "/api/links" , { look: look } , true );
    const opened = await this.readWaiting();
    const there = new Map( rows.map( ( row ) => [ row.id , row ] ) );
    const cards = [];
    if ( this.linking() ) {
      for ( const [ secret , id ] of this.links ) {
        const family = this.index.family( id ) , keys = await this.keysOf( secret ) , row = there.get( keys.id );
        there.delete( keys.id );
        if ( !family || family.readable === false ) continue;
        const { card , mark } = await PhoneCode.sealCard( keys , PhoneCode.sheet( family.data ) , { barcode: family.data.barcodes[ 0 ] || "" , edit: CheckinDesk.answered( family ) } );
        const edit = opened.get( keys.id );
        // Answered, the same as the record by now, or nothing that opens.
        const done = Boolean( row && row.edit ) && ( !edit || !Object.keys( this.phoneChanges( id , edit ) ).length );
        if ( !row || row.mark !== mark || done ) cards.push( { id: keys.id , card: card , mark: mark , answers: done ? row.edit_version : 0 } );
      }
    }
    // What is left belongs to nobody. A record that did not open may be its
    // family.
    const gone = this.broken ? [] : Array.from( there.keys() );
    for ( let at = 0; at < Math.max( cards.length , gone.length ); at += 50 ) {
      await this.store.client.api.post( "/api/links" , { cards: cards.slice( at , at + 50 ) , remove: gone.slice( at , at + 50 ) } , true );
    }
  }

  // Ends every link a family has, as for a lost phone. Their pass has a new one
  // from then on.
  async newLink( id ) {
    const family = this.found( id );
    await this.store.edit( "families" , family.id , ( now ) => ( { ...now , link_round: CheckinRules.whole( now.link_round ) + 1 , merged_links: [] } ) );
    await this.refresh();
  }

  // Keeps the website key that `config website-key` made: private, the half
  // it printed, and public, the half in config.yaml. Refused unless the two
  // are one pair.
  async setWebsiteKey( private_half , public_half ) {
    const made = { public: public_half , private: CheckinText.trim( private_half ) };
    if ( !PhoneCode.validKey( made.public ) || !/^[A-Za-z0-9_-]{43}$/.test( made.private ) ) throw CheckinRules.fail( "checkin_website_key_wrong" );
    try {
      const probe = await PhoneCode.wrap( { sheet: {} , barcode: "probe" } , made.public , "check-in-server key check" );
      await PhoneCode.unwrap( Uint8Array.from( probe ) , made , "check-in-server key check" );
    } catch ( error ) {
      throw CheckinRules.fail( "checkin_website_key_wrong" );
    }
    await this.store.change( "settings" , CheckinDesk.WEBSITE_KEY , () => ( { value: made } ) );
    await this.refresh();
  }

  // Their visits stay stored, and are shown nowhere. Answers the record, for
  // putBack.
  async remove( id ) {
    const family = this.found( id );
    await this.store.remove( "families" , family.id );
    await this.refresh();
    return family.data;
  }

  async putBack( id , record ) {
    await this.store.create( "families" , record , id );
    await this.refresh();
  }

  // Makes others part of keep, all at once or not at all. Their visits are not
  // rewritten: keep remembers the ids it took over (merged_from), and the
  // index follows them. A check-in of one of them that is still on its way
  // from an offline computer arrives at keep too.
  async merge( keep , others ) {
    const ids = [ keep , ...others ].map( ( id ) => this.found( id ).id );
    if ( !others.length || new Set( ids ).size !== ids.length ) throw CheckinRules.fail( "checkin_invalid" );
    await this.store.together( ids.map( ( id ) => ( { collection: "families" , id: id } ) ) , ( records ) => {
      const [ kept , ...rest ] = records.map( ( each ) => CheckinRules.family( each ) );
      const merged_from = [ kept , ...rest ].flatMap( ( each ) => each.merged_from || [] ).concat( ids.slice( 1 ) );
      // The links of all of them go on opening the kept family's info.
      const merged_links = [ ...CheckinDesk.linksOf( { id: ids[ 0 ] , data: kept } ).slice( 1 ) , ...rest.flatMap( ( each , at ) => CheckinDesk.linksOf( { id: ids[ at + 1 ] , data: each } ) ) ];
      return [ { ...CheckinRules.merge( kept , rest , this.about() ) , merged_from: merged_from , link_round: CheckinRules.whole( kept.link_round ) , merged_links: merged_links } , ...rest.map( () => null ) ];
    } );
    await this.refresh();
    return this.family( ids[ 0 ] );
  }

  // ---- visits ---------------------------------------------------------------

  // The mode of the pickup codes.
  get pickup() { return this.index.values[ "pickup.mode" ]; }

  // Checks in the children whose ids are given. again confirms a second check-in
  // within two minutes, which is otherwise refused (checkin_recent_visit, with
  // the first one's visit_id).
  async checkIn( id , { children , again = false } , visit_id = DocsCrypto.newId() ) {
    const family = this.found( id );
    const now = this.now() , ms = Date.parse( now );
    const last = this.index.visitsOf( family.id ).slice( -1 )[ 0 ];
    // The one being saved right now is not in the index yet.
    const here = this.checkedIn.get( family.id );
    const recent = ( at ) => ms - at >= 0 && ms - at < CheckinRules.RECENT_MS;
    if ( !again ) {
      if ( here && recent( here.at ) ) throw CheckinRules.fail( "checkin_recent_visit" , { visit_id: here.visit_id } );
      if ( last && recent( Date.parse( last.data.at ) ) ) throw CheckinRules.fail( "checkin_recent_visit" , { visit_id: last.id } );
    }
    const visit = CheckinRules.newVisit( {
      family_id: family.id , record: family.data , ids: children , at: now , zone: this.index.zone,
      station: this.index.values[ "station.name" ] || this.who,
      code: this.pickup === "off" ? "" : this.newCode(),
    } );
    this.checkedIn.set( family.id , { at: ms , visit_id: visit_id } );
    try {
      await this.store.create( "visits" , visit , visit_id );
    } catch ( error ) {
      this.checkedIn.delete( family.id );
      throw error;
    }
    await this.refresh();
    return this.visit( visit_id );
  }

  // A code that no visit of today has. given: codes of visits still being saved.
  newCode() {
    const day = this.today();
    if ( this.given.day !== day ) this.given = { day: day , codes: new Set() };
    const code = CheckinRules.mintCode( ( each ) => this.given.codes.has( each ) || this.index.codeTaken( day , each ) );
    this.given.codes.add( code );
    return code;
  }

  visit( id ) {
    const visit = this.index.visit( id );
    if ( !visit ) throw CheckinRules.fail( "checkin_gone" );
    return this.index.visitView( visit );
  }

  // Today's visits with children still here: [ { visit , family , children } ].
  // text: a code, or part of a name; every match is answered, because two
  // computers can give out the same code.
  hereNow( text = "" ) {
    const rows = this.index.here( this.today() ).map( ( { visit , children } ) => ( { visit: this.index.visitView( visit ) , family: this.index.family( visit.data.family_id ) , children: children } ) );
    const code = CheckinRules.codeIn( text ) , words = CheckinText.words( CheckinText.fold( text ) );
    if ( !words.length ) return rows;
    const coded = rows.filter( ( { visit } ) => visit.code !== "" && visit.code === code );
    if ( coded.length ) return coded;
    return rows.filter( ( { visit , family } ) => {
      const names = CheckinText.fold( [ visit.name , ...visit.children.map( ( each ) => each.name ) , ...family.words ].join( " " ) );
      return words.every( ( word ) => names.includes( word ) );
    } );
  }

  // Marks children of a visit as picked up. to: who took them, or "".
  async checkOut( visit_id , children , to = "" ) {
    const now = this.now();
    await this.store.edit( "visits" , visit_id , ( visit ) => ( {
      ...visit,
      children: visit.children.map( ( each ) => ( children.includes( each.id ) && !each.out_at ? { ...each , out_at: now , out_to: CheckinText.trim( to ).slice( 0 , 200 ) } : each ) ),
    } ) );
    await this.refresh();
  }

  async undoCheckOut( visit_id , children ) {
    await this.store.edit( "visits" , visit_id , ( visit ) => ( {
      ...visit,
      children: visit.children.map( ( each ) => ( children.includes( each.id ) ? { ...each , out_at: "" , out_to: "" } : each ) ),
    } ) );
    await this.refresh();
  }

  async removeVisit( id ) {
    const visit = this.index.visit( id );
    if ( !visit ) throw CheckinRules.fail( "checkin_gone" );
    await this.store.remove( "visits" , id );
    const here = this.checkedIn.get( visit.data.family_id );
    if ( here && here.visit_id === id ) this.checkedIn.delete( visit.data.family_id );
    await this.refresh();
    return visit.data;
  }

  async putBackVisit( id , record ) {
    await this.store.create( "visits" , record , id );
    await this.refresh();
  }

  // ---- settings -------------------------------------------------------------

  computer() {
    try { return JSON.parse( this.kept.getItem( CheckinDesk.COMPUTER ) ) || {}; } catch ( error ) { return {}; }
  }

  // Every setting in effect: the app's from its records, this computer's own
  // from this browser.
  valuesOf( records ) {
    const saved = new Map();
    const computer = this.computer();
    CheckinSettings.fields.forEach( ( { path , computer: own } ) => { if ( own && path in computer ) saved.set( path , computer[ path ] ); } );
    records.forEach( ( record ) => {
      const field = CheckinSettings.ofId( record.id );
      if ( field && record.data ) saved.set( field.path , record.data.value );
    } );
    return CheckinSettings.values( saved );
  }

  settings() {
    return { fields: CheckinSettings.fields , values: this.index.values };
  }

  // edits: path -> value, as a form has them. One bad value saves nothing, and
  // a value already in effect writes nothing.
  async saveSettings( edits ) {
    const changed = Object.entries( edits ).map( ( [ path , raw ] ) => [ path , CheckinSettings.read( path , raw ) ] ).filter( ( [ path , value ] ) => value !== this.index.values[ path ] );
    const own = changed.filter( ( [ path ] ) => CheckinSettings.field( path ).computer );
    if ( own.length ) this.kept.setItem( CheckinDesk.COMPUTER , JSON.stringify( { ...this.computer() , ...Object.fromEntries( own ) } ) );
    for ( const [ path , value ] of changed ) {
      if ( !CheckinSettings.field( path ).computer ) await this.store.change( "settings" , CheckinSettings.idOf( path ) , () => ( { value: value } ) );
    }
    await this.refresh();
    return this.index.values;
  }

  // ---- files: { name , bytes } ----------------------------------------------

  exportFamilies() {
    return { name: "families_" + this.today().replaceAll( "-" , "" ) + ".xlsx" , bytes: CheckinExport.workbook( CheckinExport.families( this.index , this.today() ) ) };
  }

  // Everything in the app, locked with its key (copy.js), with counts and
  // broken beside it.
  async exportCopy() {
    // What other computers saved meanwhile, when there is a server to ask.
    await this.store.sync.sync();
    const made = await CheckinCopy.make( this.store , this.now() );
    return { name: "checkin_copy_" + this.today().replaceAll( "-" , "" ) + ".json" , ...made };
  }

  exportHistory() {
    return { name: "checkins_" + this.today().replaceAll( "-" , "" ) + ".xlsx" , bytes: CheckinExport.workbook( CheckinExport.history( this.index , this.index.days() , this.now() ) ) };
  }

  exportDay( text ) {
    const day = this.dayOf( text );
    const total = this.index.days().find( ( row ) => row.day === day ) || { day: day , families: 0 , children: 0 };
    return { name: "checkins_" + CheckinDays.label( day ) + ".xlsx" , bytes: CheckinExport.workbook( CheckinExport.history( this.index , [ total ] , this.now() ) ) };
  }

  exportBarcodes() {
    return { name: "barcodes_" + this.today().replaceAll( "-" , "" ) + ".xlsx" , bytes: CheckinExport.workbook( CheckinExport.barcodes( this.index , this.now() ) ) };
  }
}

// Where this computer's own settings are kept.
CheckinDesk.COMPUTER = "checkin-computer";
// The id of the website key's record, among the settings.
CheckinDesk.WEBSITE_KEY = "website-key";
// The settings only the owner may change; the server refuses them from anyone
// else (checkinOwnerSettings in server/routes/checkin.go).
CheckinDesk.OWNER_SETTINGS = [ "site-public_url" , CheckinDesk.WEBSITE_KEY ];
