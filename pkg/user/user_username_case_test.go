// Vikunja is a to-do list application to facilitate your life.
// Copyright 2018-present Vikunja and contributors. All rights reserved.
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.
package user

import (
	"context"
	"errors"
	"testing"

	"code.vikunja.io/api/pkg/db"
	"code.vikunja.io/api/pkg/modules/keyvalue"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"xorm.io/xorm"
)

const caseTestPassword = "12345678"

// insertCaseUser writes a user straight to the table, so the tests can build
// rows the registration check would refuse (two names differing only by case).
func insertCaseUser(t *testing.T, s *xorm.Session, username, email string) *User {
	t.Helper()
	hash, err := HashPassword(caseTestPassword)
	require.NoError(t, err)
	u := &User{Username: username, Email: email, Password: hash, Issuer: IssuerLocal, Status: StatusActive}
	_, err = s.Insert(u)
	require.NoError(t, err)
	return u
}

func signIn(s *xorm.Session, username, password string) (*User, error) {
	return CheckUserCredentials(context.Background(), s, &Login{Username: username, Password: password})
}

func TestCheckUserCredentialsUsernameCase(t *testing.T) {
	t.Run("any case of the stored name signs in", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()
		lower := insertCaseUser(t, s, "samcase", "samcase@example.com")
		mixed := insertCaseUser(t, s, "MixedCase", "mixedcase@example.com")

		for _, typed := range []string{"samcase", "Samcase", "SAMCASE"} {
			got, err := signIn(s, typed, caseTestPassword)
			require.NoError(t, err, typed)
			assert.Equal(t, lower.ID, got.ID, typed)
		}
		for _, typed := range []string{"MixedCase", "mixedcase", "MIXEDCASE"} {
			got, err := signIn(s, typed, caseTestPassword)
			require.NoError(t, err, typed)
			assert.Equal(t, mixed.ID, got.ID, typed)
		}
	})
	t.Run("wrong password still fails whatever the case", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()
		insertCaseUser(t, s, "samcase", "samcase@example.com")

		_, err := signIn(s, "SAMCASE", "not-the-password")
		assert.True(t, IsErrWrongUsernameOrPassword(err))
	})
	t.Run("email sign in is unchanged", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		got, err := signIn(s, "user1@example.com", caseTestPassword)
		require.NoError(t, err)
		assert.Equal(t, int64(1), got.ID)
	})
	t.Run("a bot cannot be reached by another case", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		// Bots have no password hash: the compare would fail with a hash error, not a wrong password.
		_, err := signIn(s, "BOT-OWNER-A-ASSISTANT", caseTestPassword)
		assert.True(t, IsErrWrongUsernameOrPassword(err), "got %v", err)
	})
}

func TestCheckUserCredentialsAmbiguousUsername(t *testing.T) {
	setup := func(t *testing.T) (s *xorm.Session, upper, lower *User) {
		db.LoadAndAssertFixtures(t)
		s = db.NewSession()
		t.Cleanup(func() { s.Close() })
		upper = insertCaseUser(t, s, "Twin", "twin-upper@example.com")
		lower = insertCaseUser(t, s, "twin", "twin-lower@example.com")
		_ = keyvalue.Del(upper.GetFailedPasswordAttemptsKey())
		_ = keyvalue.Del(lower.GetFailedPasswordAttemptsKey())
		return s, upper, lower
	}

	t.Run("a name matching both with no exact match is refused", func(t *testing.T) {
		s, upper, lower := setup(t)

		for _, typed := range []string{"TWIN", "tWin"} {
			got, err := signIn(s, typed, caseTestPassword)
			require.Error(t, err, typed)
			assert.Nil(t, got, typed)
			assert.Equal(t, ErrWrongUsernameOrPassword{}, err, typed)
		}
		// Nobody was picked, so nobody is charged a failed attempt.
		for _, u := range []*User{upper, lower} {
			_, exists, err := keyvalue.Get(u.GetFailedPasswordAttemptsKey())
			require.NoError(t, err)
			assert.False(t, exists)
		}
	})
	t.Run("the refusal has the status and body of a wrong password", func(t *testing.T) {
		s, _, _ := setup(t)

		_, ambiguous := signIn(s, "TWIN", caseTestPassword)
		_, unknown := signIn(s, "nobodyhere", caseTestPassword)
		_, wrong := signIn(s, "Twin", "not-the-password")
		require.Error(t, ambiguous)
		require.Error(t, unknown)
		require.Error(t, wrong)

		want := ErrWrongUsernameOrPassword{}.HTTPError()
		for name, err := range map[string]error{"ambiguous": ambiguous, "unknown": unknown, "wrong": wrong} {
			var e ErrWrongUsernameOrPassword
			require.True(t, errors.As(err, &e), name)
			assert.Equal(t, want, e.HTTPError(), name)
		}
	})
	t.Run("an exact match to one of them still signs in", func(t *testing.T) {
		s, upper, lower := setup(t)

		got, err := signIn(s, "Twin", caseTestPassword)
		require.NoError(t, err)
		assert.Equal(t, upper.ID, got.ID)

		got, err = signIn(s, "twin", caseTestPassword)
		require.NoError(t, err)
		assert.Equal(t, lower.ID, got.ID)
	})
	t.Run("unknown and ambiguous take the same step in the lookup", func(t *testing.T) {
		// CheckUserCredentials hashes a dummy password on any lookup error, so the
		// two paths are timing-equal only while the lookup returns the same error.
		s, _, _ := setup(t)

		_, unknown := getUserByUsernameOrEmail(s, "nobodyhere")
		_, ambiguous := getUserByUsernameOrEmail(s, "TWIN")
		assert.Equal(t, ErrUserDoesNotExist{}, unknown)
		assert.Equal(t, unknown, ambiguous)
	})
}

// Regression guard: passes before and after the change.
func TestCheckUserCredentialsUnknownMatchesWrongPassword(t *testing.T) {
	db.LoadAndAssertFixtures(t)
	s := db.NewSession()
	defer s.Close()

	_, unknown := signIn(s, "dfstestuu", caseTestPassword)
	_, wrong := signIn(s, "user1", "not-the-password")
	assert.Equal(t, ErrWrongUsernameOrPassword{}, unknown)
	assert.Equal(t, ErrWrongUsernameOrPassword{}, wrong)
}

func TestUsernameCaseUniqueness(t *testing.T) {
	t.Run("registering a case variant is refused like an exact duplicate", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		_, exact := CreateUser(s, &User{Username: "user1", Email: "exact-dup@example.com", Password: caseTestPassword})
		require.Error(t, exact)
		for _, name := range []string{"USER1", "User1"} {
			_, err := CreateUser(s, &User{Username: name, Email: "variant@example.com", Password: caseTestPassword})
			require.Error(t, err, name)
			assert.True(t, IsErrUsernameExists(err), name)
			assert.Equal(t, exact.(ErrUsernameExists).HTTPError(), err.(ErrUsernameExists).HTTPError(), name)
		}
	})
	t.Run("renaming to a case variant of another user is refused", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		_, exact := UpdateUser(s, &User{ID: 2, Username: "user1"}, false)
		var want *ErrUsernameExists
		require.True(t, errors.As(exact, &want))
		for _, name := range []string{"USER1", "User1"} {
			_, err := UpdateUser(s, &User{ID: 2, Username: name}, false)
			var got *ErrUsernameExists
			require.True(t, errors.As(err, &got), "%s: %v", name, err)
			assert.Equal(t, want.HTTPError(), got.HTTPError(), name)
		}
	})
	t.Run("changing the case of your own name is allowed", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		updated, err := UpdateUser(s, &User{ID: 1, Username: "User1"}, false)
		require.NoError(t, err)
		assert.Equal(t, "User1", updated.Username)
	})
	t.Run("a new name still registers", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		created, err := CreateUser(s, &User{Username: "brandnewname", Email: "brandnew@example.com", Password: caseTestPassword})
		require.NoError(t, err)
		assert.Equal(t, "brandnewname", created.Username)
	})
}
