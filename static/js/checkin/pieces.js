// Text and buttons for what both the app's screens (screens.js) and the
// public website (site/) show.
const CheckinPieces = {
  // checkin.<key>, with each {name} in it replaced from values.
  text( key , values ) {
    return Object.entries( values || {} ).reduce( ( text , [ name , value ] ) => text.replaceAll( "{" + name + "}" , () => String( value ) ) , I18n.get( "checkin." + key ) );
  },

  // "1 visit" or "2 visits": checkin.<key>_one and checkin.<key>.
  count( key , count , values ) {
    return this.text( count === 1 ? key + "_one" : key , { ...values , count: count.toLocaleString() } );
  },

  // options: { tone , icon , label , class , write }. label is for a button
  // with only an icon. write: gone for someone who may only look.
  button( text , run , options = {} ) {
    const attrs = { type: "button" };
    if ( options.label ) Object.assign( attrs , { "aria-label": options.label , title: options.label } );
    if ( options.write ) attrs[ "data-write" ] = "";
    // It adds a row above itself: the button moves down, not the page.
    if ( options.grows ) attrs[ "data-scroll" ] = "free";
    const node = Dom.el( "button" , { class: "btn btn-" + ( options.tone || "outline-secondary" ) + ( options.class ? " " + options.class : "" ) , attrs: attrs , on: { click: run } } );
    if ( options.icon ) node.append( Dom.el( "i" , { class: "bi " + options.icon , attrs: { "aria-hidden": "true" } } ) );
    if ( text ) node.append( Dom.el( "span" , { text: text } ) );
    return node;
  },
};
