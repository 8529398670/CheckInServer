// The encryption key in a link: https://.../login/<credential>#k=<encryption key>.
//
// A browser never sends what follows the # to a server. This runs before
// every other script, takes the key and clears the address, so nothing that
// reads the address later (page tracking, a copied URL, Back) can see it.
const CheckinLink = {
  prefix: "#k=",
  // The key a link brought, until the app screen saves it.
  key: "",
  // What an unlocked app puts in the links made here (checkin.js).
  share: "",
  // Called when a link is opened in a tab that is already on this page.
  onKey: null,

  take() {
    const hash = window.location.hash;
    if ( !hash.startsWith( this.prefix ) ) return false;
    window.history.replaceState( window.history.state , "" , window.location.pathname + window.location.search );
    try {
      this.key = decodeURIComponent( hash.slice( this.prefix.length ) );
    } catch ( error ) {
      this.key = "";
    }
    return this.key !== "";
  },

  // Where signing in ends up: the app, carrying the key across the page load.
  home() {
    return "/" + ( this.key ? this.prefix + this.key : "" );
  },

  // A sign-in or invite link, with the key while the app is unlocked here.
  full( path ) {
    return window.location.origin + path + ( this.share ? this.prefix + this.share : "" );
  },

  // The line under such a link. "" where there is no checkin.
  note() {
    if ( typeof Checkin === "undefined" || !Checkin.on ) return "";
    return I18n.get( this.share ? "checkin.link_has_key" : "checkin.link_no_key" );
  },
};

CheckinLink.take();
window.addEventListener( "hashchange" , () => {
  if ( CheckinLink.take() && CheckinLink.onKey ) CheckinLink.onKey();
} );
