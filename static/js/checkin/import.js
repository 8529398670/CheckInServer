// Bringing a full copy back in (import_page.js is the screen). Reading
// the file only makes a plan, which the screen shows; nothing is saved until
// run() gets the steps of that plan.
//
// Nothing is ever deleted: a record that the file lacks stays. Reading the same
// file twice, or again after it stopped half way, changes nothing the second
// time.
//
// A plan is { made_at , missing , same , asks , left , merged }. asks are the
// records someone has to decide about, each { key , choice , ... }; left are
// those that will not be saved, each { name , reason }.
//
// A step is { collection , id , change }, change as CheckinStore.swap takes it.
// It works from the record as it is by then, not as it was when the plan was
// made, so what another computer saved meanwhile is kept.

const CheckinImport = {
  SKIP: "skip",
  ADD: "add",

  fail( code , more ) {
    return Object.assign( new Error( code ) , { code: code } , more );
  },

  // The fields of two family records that differ, as text: [ { path , from , to } ].
  differences( before , after ) {
    const was = PhoneCode.sheet( before ) , is = PhoneCode.sheet( after );
    const text = ( list ) => ( Array.isArray( list ) ? list.map( ( { id , ...rest } ) => Object.values( rest ).filter( ( value ) => value !== "" && value !== -1 ).join( " " ) ).join( ", " ) : list );
    const found = PhoneCode.paths().map( ( path ) => ( { path: path , from: text( was[ path ] ) , to: text( is[ path ] ) } ) );
    found.push( { path: "barcodes" , from: before.barcodes.join( ", " ) , to: after.barcodes.join( ", " ) } );
    return found.filter( ( each ) => each.from !== each.to );
  },

  // held: what CheckinCopy.open answered. missing: records the app lacks, by
  // collection; asks: those that differ, where the app's stays unless the
  // choice is ADD. owner: whether this is the owner, whose settings are left
  // out for anyone else.
  async copy( held , desk , owner = true ) {
    const plan = { made_at: held.made_at , missing: {} , same: 0 , asks: [] , left: [] , merged: 0 };
    const records = held.records || {};
    const names = new Map( ( records.families || [] ).map( ( { id , data } ) => {
      try { return [ id , CheckinRules.name( CheckinRules.family( data ) ) ]; } catch ( error ) { return [ id , "" ]; }
    } ) );
    const shape = {
      families: ( data ) => CheckinRules.family( data ),
      visits: ( data ) => CheckinRules.visit( data ),
      settings: ( data , id ) => {
        const field = CheckinSettings.ofId( id );
        if ( field ) CheckinSettings.read( field.path , data.value );
        else if ( id !== CheckinDesk.WEBSITE_KEY || !data.value || !data.value.private || !data.value.public ) throw this.fail( "checkin_invalid" );
      },
    };
    const title = ( collection , id , data ) => {
      if ( collection === "families" ) return names.get( id ) || id;
      if ( collection === "visits" ) return CheckinRules.visit( data ).name + ", " + CheckinDays.label( data.day );
      return id;
    };
    for ( const collection of CheckinKeys.COLLECTIONS ) {
      const now = new Map( ( await desk.store.list( collection ) ).records.map( ( record ) => [ record.id , record ] ) );
      plan.missing[ collection ] = [];
      for ( const record of records[ collection ] || [] ) {
        const { id , data } = record;
        const here = now.get( id );
        if ( here && DocsSync.same( here.data , data ) ) { plan.same += 1; continue; }
        try {
          if ( !DocsCrypto.validDocId( id ) || !data ) throw this.fail( "checkin_invalid" );
          shape[ collection ]( data , id );
        } catch ( error ) {
          if ( !error.code ) throw error;
          plan.left.push( { name: collection === "settings" ? String( id ) : names.get( id ) || String( id ) , reason: "checkin_invalid" } );
          continue;
        }
        if ( !owner && collection === "settings" && CheckinDesk.OWNER_SETTINGS.includes( id ) ) {
          plan.left.push( { name: String( id ) , reason: "owner_only" } );
          continue;
        }
        const entry = { collection: collection , id: id , data: data , name: title( collection , id , data ) };
        // It is part of another family by now, and its visits with it.
        if ( !here && collection === "families" && desk.index.ownerOf( id ) ) plan.merged += 1;
        else if ( !here ) plan.missing[ collection ].push( entry );
        else plan.asks.push( { ...entry , key: String( plan.asks.length ) , choice: this.SKIP , differences: collection === "families" ? this.differences( CheckinRules.family( here.data ) , CheckinRules.family( data ) ) : [] } );
      }
    }
    return plan;
  },

  steps( plan ) {
    return [
      // Families before their visits.
      ...CheckinKeys.COLLECTIONS.flatMap( ( collection ) => plan.missing[ collection ] ).map( ( { collection , id , data } ) => ( { collection: collection , id: id , change: ( now ) => ( now === null ? data : undefined ) } ) ),
      ...plan.asks.filter( ( ask ) => ask.choice === this.ADD ).map( ( { collection , id , data } ) => ( { collection: collection , id: id , change: ( now ) => ( now === null ? undefined : data ) } ) ),
    ];
  },

  // ---- saving ---------------------------------------------------------------

  // Saves the steps one by one, and answers what was saved: { done , error }.
  // done is [ { collection , id , before , after } ], and error what stopped
  // it, or null. progress( done , total ) as it goes.
  async run( desk , steps , progress = () => {} ) {
    const done = [];
    let error = null;
    for ( const [ at , { collection , id , change } ] of steps.entries() ) {
      try {
        const saved = await desk.store.swap( collection , id , change );
        if ( saved ) done.push( { collection: collection , id: id , ...saved } );
      } catch ( problem ) {
        error = problem;
        break;
      }
      progress( at + 1 , steps.length );
    }
    if ( !error ) await desk.refresh();
    return { done: done , error: error };
  },

  // Takes back what run saved, the last first. What someone changed since then
  // stays: answers how many records were left for that.
  async undo( desk , done , progress = () => {} ) {
    const ours = new Set( done.map( ( each ) => each.id ) );
    await desk.refresh();
    let kept = 0;
    for ( const [ at , { collection , id , before , after } ] of done.slice().reverse().entries() ) {
      const busy = collection === "families" && before === null && desk.index.visitsOf( id ).some( ( visit ) => !ours.has( visit.id ) );
      let stays = false;
      await desk.store.swap( collection , id , ( now ) => {
        stays = false;
        if ( now === null ) return undefined;
        if ( !busy && DocsSync.same( now , after ) ) return before;
        stays = true;
        if ( before === null || collection !== "families" ) return undefined;
        // Where both changed a field, the later change stays.
        stays = false;
        return DocsSync.mergeFields( { base: after , mine: now , theirs: before , clashes: [] } );
      } );
      if ( stays ) kept += 1;
      progress( at + 1 , done.length );
    }
    await desk.refresh();
    return kept;
  },
};
