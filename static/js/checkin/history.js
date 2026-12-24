// The check-in history: every day someone came, and one day's check-ins.

const CheckinHistory = CheckinScreens.add( {
  view: "history",

  init() {
    Dom.get( "history-order" ).addEventListener( "change" , () => this.refresh() );
  },

  open() { this.refresh(); },

  clear() { [ "history-totals" , "history-list" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) ); },

  refresh() {
    const days = CheckinScreens.desk.days();
    const sum = ( name ) => days.reduce( ( total , day ) => total + day[ name ] , 0 );
    Dom.swap( Dom.get( "history-totals" ),
      CheckinScreens.stat( days.length , CheckinScreens.text( "total_days" ) ),
      CheckinScreens.stat( sum( "families" ) , CheckinScreens.text( "total_check_ins" ) ),
      CheckinScreens.stat( sum( "children" ) , CheckinScreens.text( "total_children" ) ) );
    const order = Dom.get( "history-order" ).value;
    if ( order === "oldest" ) days.reverse();
    if ( order === "busiest" ) days.sort( ( a , b ) => b.children - a.children );
    Dom.swap( Dom.get( "history-list" ) , ...( days.length ? days.map( ( day ) => {
      const pills = Dom.el( "span" , { class: "d-flex flex-wrap justify-content-end gap-1" , children: [
        CheckinScreens.pill( CheckinScreens.count( "check_ins" , day.families ) ),
        CheckinScreens.pill( CheckinScreens.count( "children" , day.children ) , "main" ),
      ] } );
      return CheckinScreens.pick( day.date , pills , () => CheckinScreens.go( "day" , { day: day.date } ) );
    } ) : [ CheckinScreens.empty( CheckinScreens.text( "no_days" ) ) ] ) );
  },
} );

const CheckinDay = CheckinScreens.add( {
  view: "day",
  day: "",
  sort: "time",
  up: true,

  init() {
    Dom.get( "day-download" ).addEventListener( "click" , () => CheckinScreens.download( CheckinScreens.desk.exportDay( this.day ) ) );
    Dom.onPress( Dom.get( "day-duplicates" ) , () => this.removeDuplicates() );
    Dom.all( "[data-day-sort]" ).forEach( ( button ) => button.addEventListener( "click" , () => {
      const sort = button.getAttribute( "data-day-sort" );
      this.up = this.sort === sort ? !this.up : true;
      this.sort = sort;
      this.refresh();
    } ) );
  },

  // Without one: today.
  open( { day } ) {
    this.day = day || CheckinDays.label( CheckinScreens.desk.today() );
    this.refresh();
  },

  clear() {
    this.day = "";
    [ "day-pills" , "day-rows" , "day-title" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
  },

  // A family's second check-in of the day, and any after it.
  extra( visits ) {
    const seen = new Set();
    return visits.filter( ( visit ) => seen.has( visit.family_id ) || !seen.add( visit.family_id ) );
  },

  refresh() {
    const { visits } = CheckinScreens.desk.day( this.day );
    const { admin } = CheckinScreens;
    Dom.text( Dom.get( "day-title" ) , this.day );
    const extra = new Set( this.extra( visits ).map( ( visit ) => visit.id ) );
    const children = visits.reduce( ( sum , visit ) => sum + visit.children.length , 0 );
    const firsts = visits.filter( ( visit ) => visit.first_visit ).length;
    Dom.swap( Dom.get( "day-pills" ),
      CheckinScreens.pill( CheckinScreens.count( "check_ins" , visits.length ) ),
      CheckinScreens.pill( CheckinScreens.count( "children" , children ) , "main" ),
      firsts > 0 && CheckinScreens.pill( CheckinScreens.count( "new_families" , firsts ) , "good" ),
      extra.size > 0 && CheckinScreens.pill( CheckinScreens.count( "extra" , extra.size ) , "bad" ) );
    Dom.show( Dom.get( "day-duplicates" ) , admin && extra.size > 0 );
    Dom.show( Dom.get( "day-empty" ) , !visits.length );
    Dom.show( Dom.get( "day-table" ) , visits.length > 0 );
    // Days with plain tags only have neither.
    const coded = visits.some( ( visit ) => visit.code ) , out = visits.some( ( visit ) => visit.children.some( ( each ) => each.out_at ) );
    Dom.show( Dom.get( "day-code" ) , coded );
    Dom.show( Dom.get( "day-out" ) , out );
    Dom.all( "[data-day-sort]" ).forEach( ( button ) => {
      const on = button.getAttribute( "data-day-sort" ) === this.sort;
      if ( on ) button.closest( "th" ).setAttribute( "aria-sort" , this.up ? "ascending" : "descending" );
      else button.closest( "th" ).removeAttribute( "aria-sort" );
    } );
    const by = {
      name: ( a , b ) => a.name.localeCompare( b.name ),
      time: ( a , b ) => CheckinText.order( a.time , b.time ),
      children: ( a , b ) => a.children.length - b.children.length,
    }[ this.sort ];
    const rows = visits.slice().sort( ( a , b ) => by( a , b ) * ( this.up ? 1 : -1 ) );
    Dom.swap( Dom.get( "day-rows" ) , ...rows.map( ( visit ) => this.row( visit , { extra: extra.has( visit.id ) , coded: coded , out: out } , admin ) ) );
  },

  row( visit , { extra , coded , out } , admin ) {
    const cell = ( key , content ) => Dom.el( "td" , { attrs: { "data-label": CheckinScreens.text( key ) } , ...( content instanceof Node ? { children: [ content ] } : { text: content } ) } );
    const name = Dom.el( "span" , { children: [ Dom.el( "span" , { text: visit.name } ) ] } );
    if ( visit.first_visit ) name.append( " " , Dom.badge( CheckinScreens.text( "new" ) , "success" ) );
    if ( extra ) name.append( " " , Dom.badge( CheckinScreens.text( "badge_double" ) , "danger" ) );
    const left = visit.children.filter( ( each ) => each.out_at ).map( ( each ) => CheckinScreens.text( each.out_to ? "left_with" : "left" , { name: each.name , time: each.out_time , to: each.out_to } ) );
    const cells = [
      cell( "name" , name ) , cell( "time" , visit.time ) , cell( "children_column" , visit.children.map( ( each ) => each.name ).join( ", " ) ),
      ...( coded ? [ cell( "code" , visit.code ) ] : [] ),
      ...( out ? [ cell( "checked_out" , left.join( "; " ) ) ] : [] ),
    ];
    const actions = [];
    actions.push( CheckinScreens.button( "" , () => CheckinPrinter.visit( visit.id ) , { icon: "bi-printer" , label: CheckinScreens.text( "print_visit" , { name: visit.name } ) , class: "btn-sm" , write: true } ) );
    if ( admin ) actions.push( CheckinScreens.button( "" , () => this.remove( [ visit ] , "undo_visit" ) , { tone: "outline-danger" , icon: "bi-trash" , label: CheckinScreens.text( "delete_visit" , { name: visit.name } ) , class: "btn-sm" } ) );
    cells.push( Dom.el( "td" , { children: actions.length ? [ Dom.el( "div" , { class: "row-actions" , children: actions } ) ] : [] } ) );
    return Dom.el( "tr" , { class: extra ? "checkin-row-extra" : visit.first_visit ? "checkin-row-first" : "" , children: cells } );
  },

  async remove( visits , label ) {
    const { desk } = CheckinScreens;
    const records = new Map();
    await CheckinScreens.save( label,
      async () => { for ( const { id } of visits ) records.set( id , await desk.removeVisit( id ) ); },
      async () => { for ( const [ id , record ] of records ) await desk.putBackVisit( id , record ); } );
  },

  async removeDuplicates() {
    const extra = this.extra( CheckinScreens.desk.day( this.day ).visits );
    if ( !extra.length || !await Dom.confirm( CheckinScreens.count( "extra_confirm" , extra.length ) ) ) return;
    await this.remove( extra , "undo_visits" );
  },
} );
