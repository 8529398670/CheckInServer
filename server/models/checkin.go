package models

import (
	errors "errors"
	time "time"

	db "github.com/8529398670/CheckInServer/server/db"
	encryption "github.com/8529398670/CheckInServer/server/encryption"
)

// CheckinComputer is a browser that keeps an offline copy, and whose it is. Its
// credential outlives the sign-in, for one purpose: to be told that the
// account was disabled or deleted, so the copy must go.
type CheckinComputer struct {
	ID         string    `json:"id"`
	UserID     uint64    `json:"user_id"`
	SecretHash string    `json:"secret_hash"`
	CreatedAt  time.Time `json:"created_at"`
}

// checkinComputersMax is how many browsers one account is remembered on. The
// oldest go first; one forgotten is never told to clear its copy, and gets a
// new credential the next time it is used signed in.
const checkinComputersMax = 200

// AddCheckinComputer remembers a browser and returns its credential, shown once.
func AddCheckinComputer( store *db.Store , user_id uint64 ) ( credential string , err error ) {
	secret := encryption.GenerateURLToken( 32 )
	computer := &CheckinComputer{ ID: encryption.GenerateURLToken( 12 ) , UserID: user_id , SecretHash: encryption.Sha256Hex( secret ) , CreatedAt: time.Now().UTC() }
	var oldest *CheckinComputer
	count := 0
	err = store.ForEach( db.BucketCheckinComputers , func() any { return &CheckinComputer{} } , func( key []byte , item any ) bool {
		other := item.( *CheckinComputer )
		if other.UserID != user_id { return true }
		count++
		if oldest == nil || other.CreatedAt.Before( oldest.CreatedAt ) { oldest = other }
		return true
	} )
	if err != nil { return }
	if count >= checkinComputersMax {
		if err = store.Delete( db.BucketCheckinComputers , []byte( oldest.ID ) ); err != nil { return }
	}
	if err = store.Put( db.BucketCheckinComputers , []byte( computer.ID ) , computer ); err != nil { return }
	credential = joinCredential( store , computer.ID , secret )
	return
}

// CheckinComputerMustClear is whether the browser holding credential must delete
// its copy: only when it is known, and its account is disabled, expired or
// gone. A credential this database does not know (it was restored from an
// older backup, say) is no reason to delete anything.
func CheckinComputerMustClear( store *db.Store , credential string ) ( clear bool , err error ) {
	id , secret , ok := splitCredential( store , credential )
	if ok == false { return }
	computer := &CheckinComputer{}
	err = store.Get( db.BucketCheckinComputers , []byte( id ) , computer )
	if errors.Is( err , db.ErrNotFound ) {
		err = nil
		return
	}
	if err != nil || encryption.ConstantTimeEqual( computer.SecretHash , encryption.Sha256Hex( secret ) ) == false { return }
	user , err := GetUser( store , computer.UserID )
	if errors.Is( err , db.ErrNotFound ) {
		clear , err = true , nil
		return
	}
	if err != nil { return }
	clear = user.Disabled()
	return
}
