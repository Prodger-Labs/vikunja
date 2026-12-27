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

package models

import (
	"crypto/hmac"
	"crypto/sha512"
	"encoding/hex"
	"time"

	"code.vikunja.io/api/pkg/config"
	"code.vikunja.io/api/pkg/cron"
	"code.vikunja.io/api/pkg/db"
	"code.vikunja.io/api/pkg/events"
	"code.vikunja.io/api/pkg/log"
	"code.vikunja.io/api/pkg/user"
	"code.vikunja.io/api/pkg/utils"
	"code.vikunja.io/api/pkg/web"

	"github.com/google/uuid"
	"xorm.io/builder"
	"xorm.io/xorm"
)

// Session represents an active user session with a refresh token.
type Session struct {
	// The session UUID. Embedded in JWTs as the `sid` claim.
	ID string `xorm:"varchar(36) not null unique pk" json:"id" param:"session" readOnly:"true" doc:"The session UUID; embedded in JWTs as the sid claim."`
	// The owning user.
	UserID int64 `xorm:"bigint not null index" json:"-"`
	// SHA-256 hash of the refresh token. Used for lookup on refresh.
	TokenHash string `xorm:"varchar(64) not null unique index" json:"-"`
	// The cleartext refresh token. Only populated on session creation, never stored.
	RefreshToken string `xorm:"-" json:"refresh_token,omitempty" readOnly:"true" doc:"The cleartext refresh token; returned only once by the login flow, never on listing."`
	// User-Agent string from the login request.
	DeviceInfo string `xorm:"text" json:"device_info" readOnly:"true" doc:"User-Agent string captured from the login request."`
	// IP address from the login request.
	IPAddress string `xorm:"varchar(100)" json:"ip_address" readOnly:"true" doc:"IP address captured from the login request."`
	// Whether this is a "remember me" session (controls max refresh lifetime).
	IsLongSession bool `xorm:"not null default false" json:"-"`
	// Raw OIDC ID token, kept so logout can replay it as id_token_hint. Empty for non-OIDC sessions.
	OIDCIDToken string `xorm:"text" json:"-"`
	// OIDC provider that created this session, used to find its end-session endpoint at logout.
	OIDCProviderKey string `xorm:"varchar(250)" json:"-"`
	// When this session was last refreshed.
	LastActive time.Time `xorm:"not null" json:"last_active" readOnly:"true" doc:"When this session was last refreshed."`
	// When this session was created (login time).
	Created time.Time `xorm:"created not null" json:"created" readOnly:"true" doc:"When this session was created (login time)."`

	web.Permissions `xorm:"-" json:"-"`
	web.CRUDable    `xorm:"-" json:"-"`
}

func (*Session) TableName() string {
	return "sessions"
}

// HashSessionToken returns the hex-encoded SHA-256 hash of a token string.
// No salt needed because refresh tokens are high-entropy random strings,
// not human passwords — rainbow tables and dictionary attacks don't apply.
func HashSessionToken(token string) string {
	return utils.Sha256Hex(token)
}

// generateHashedToken creates a cryptographically random token and returns both
// the raw hex-encoded token (to give to the client) and its SHA-256 hash (to store).
func generateHashedToken() (rawToken, hash string, err error) {
	tokenBytes, err := utils.CryptoRandomBytes(128)
	if err != nil {
		return "", "", err
	}
	rawToken = hex.EncodeToString(tokenBytes)
	return rawToken, HashSessionToken(rawToken), nil
}

// SessionOIDCData carries the OIDC metadata persisted on a session so an
// RP-Initiated Logout request can be built later. Nil for non-OIDC logins.
type SessionOIDCData struct {
	IDToken     string
	ProviderKey string
}

// CreateSession creates a new session record and generates a refresh token.
// Returns the session with RefreshToken populated (cleartext, shown only once).
// Pass oidc for OpenID Connect logins to persist the logout data; nil otherwise.
func CreateSession(s *xorm.Session, userID int64, deviceInfo, ipAddress string, isLongSession bool, oidc *SessionOIDCData) (*Session, error) {
	rawToken, hash, err := generateHashedToken()
	if err != nil {
		return nil, err
	}

	session := &Session{
		ID:            uuid.New().String(),
		UserID:        userID,
		TokenHash:     hash,
		DeviceInfo:    deviceInfo,
		IPAddress:     ipAddress,
		IsLongSession: isLongSession,
		LastActive:    time.Now(),
	}
	if oidc != nil {
		session.OIDCIDToken = oidc.IDToken
		session.OIDCProviderKey = oidc.ProviderKey
	}

	_, err = s.Insert(session)
	if err != nil {
		return nil, err
	}

	session.RefreshToken = rawToken
	return session, nil
}

// GetSessionByRefreshToken finds a session by the SHA-256 hash of the provided token.
// With previousOK, a token that was just rotated away still finds its session
// while its successor has not been presented yet (see nextRefreshToken). The
// caller tells the two apart by comparing session.TokenHash with
// HashSessionToken(token).
func GetSessionByRefreshToken(s *xorm.Session, token string, previousOK bool) (*Session, error) {
	candidates := []string{token}
	if previousOK {
		candidates = append(candidates, nextRefreshToken(token))
	}
	for _, candidate := range candidates {
		session := &Session{}
		has, err := s.Where("token_hash = ?", HashSessionToken(candidate)).Get(session)
		if err != nil {
			return nil, err
		}
		if has {
			return session, nil
		}
	}
	return nil, &ErrSessionNotFound{}
}

// GetSessionByID finds a session by its UUID.
func GetSessionByID(s *xorm.Session, id string) (*Session, error) {
	session := &Session{}
	has, err := s.Where("id = ?", id).Get(session)
	if err != nil {
		return nil, err
	}
	if !has {
		return nil, &ErrSessionNotFound{}
	}
	return session, nil
}

// ReadAll returns all sessions for the authenticated user.
func (sess *Session) ReadAll(s *xorm.Session, a web.Auth, _ string, page int, perPage int) (result interface{}, resultCount int, numberOfTotalItems int64, err error) {
	// Link share tokens must not be able to list user sessions.
	if _, is := a.(*LinkSharing); is {
		return nil, 0, 0, ErrGenericForbidden{}
	}

	sessions := []*Session{}

	var where builder.Cond = builder.Eq{"user_id": a.GetID()}

	err = s.
		Where(where).
		OrderBy("last_active DESC, id DESC").
		Limit(getLimitFromPageIndex(page, perPage)).
		Find(&sessions)
	if err != nil {
		return nil, 0, 0, err
	}

	totalCount, err := s.Where(where).Count(&Session{})
	return sessions, len(sessions), totalCount, err
}

// Delete deletes a session by ID, scoped to the owning user.
func (sess *Session) Delete(s *xorm.Session, a web.Auth) error {
	deleted, err := s.Where("id = ? AND user_id = ?", sess.ID, a.GetID()).Delete(&Session{})
	if err != nil || deleted == 0 {
		return err
	}
	return revokeSessions(s, &SessionsRevokedEvent{UserID: a.GetID(), SessionID: sess.ID})
}

// Sockets close only once the caller dispatches s's pending events.
func DeleteSessionByID(s *xorm.Session, id string) (*Session, error) {
	session, err := GetSessionByID(s, id)
	if err != nil {
		return nil, err
	}
	if _, err := s.Where("id = ?", id).Delete(&Session{}); err != nil {
		return nil, err
	}
	return session, revokeSessions(s, &SessionsRevokedEvent{UserID: session.UserID, SessionID: id})
}

// UpdateSessionLastActive updates the last_active timestamp of a session.
func UpdateSessionLastActive(s *xorm.Session, sessionID string) error {
	_, err := s.Where("id = ?", sessionID).
		Cols("last_active").
		Update(&Session{LastActive: time.Now()})
	return err
}

// nextRefreshToken is the token that replaces the given one when a session is
// refreshed. It is derived from the old token and the server secret rather than
// drawn at random, so the same old token always yields the same successor.
//
// That is what lets a client whose refresh response was lost (a dropped
// connection, a cancelled page load) try again with the token it still holds:
// the server has already stored the successor's hash, so it recognises the old
// token, hands out the same successor and the client is back in step. Two
// concurrent refreshes with one token agree on the successor for the same
// reason. The old token stops working once its successor has been presented and
// rotated in turn. HMAC-SHA512 under the server secret keeps the successor as
// unpredictable as a random token to anyone without the secret.
func nextRefreshToken(token string) string {
	mac := hmac.New(sha512.New, []byte(config.ServiceSecret.GetString()))
	mac.Write([]byte("vikunja/session/next-refresh-token\x00"))
	mac.Write([]byte(token))
	return hex.EncodeToString(mac.Sum(nil))
}

// RotateRefreshToken atomically replaces the session's refresh token hash with
// that of nextRefreshToken(presentedToken) and returns the new raw token.
//
// The WHERE clause includes the old hash so a concurrent refresh cannot
// overwrite another's rotation. If the presented token was already rotated
// away by a request that stored the same successor, and previousOK is set, the
// successor is returned as is. Anything else (the session moved on to a
// different token, or previousOK is not set) is a replay and returns
// ErrSessionNotFound.
func RotateRefreshToken(s *xorm.Session, session *Session, presentedToken string, previousOK bool) (newRawToken string, err error) {
	newRawToken = nextRefreshToken(presentedToken)
	newHash := HashSessionToken(newRawToken)

	if previousOK && session.TokenHash == newHash {
		return newRawToken, nil
	}

	affected, err := s.Where("id = ? AND token_hash = ?", session.ID, session.TokenHash).
		Cols("token_hash").
		Update(&Session{TokenHash: newHash})
	if err != nil {
		return "", err
	}
	if affected == 0 {
		current, err := GetSessionByID(s, session.ID)
		if err != nil {
			return "", err
		}
		if previousOK && current.TokenHash == newHash {
			return newRawToken, nil
		}
		return "", &ErrSessionNotFound{}
	}
	return newRawToken, nil
}

// DeleteAllUserSessions removes all sessions for a user (e.g., on password change).
func DeleteAllUserSessions(s *xorm.Session, userID int64) error {
	_, err := s.Where("user_id = ?", userID).Delete(&Session{})
	if err != nil {
		return err
	}
	// An unredeemed code would otherwise still mint a fresh session.
	_, err = s.Where("user_id = ?", userID).Delete(&OAuthCode{})
	if err != nil {
		return err
	}
	return revokeSessions(s, &SessionsRevokedEvent{UserID: userID})
}

func revokeSessions(s *xorm.Session, event *SessionsRevokedEvent) error {
	if err := user.InvalidateSessionAuthCacheOnCommit(s, event.UserID); err != nil {
		return err
	}
	events.DispatchOnCommit(s, event)
	return nil
}

// RegisterSessionCleanupCron registers a cron to delete sessions whose refresh
// tokens have expired. Uses is_long_session to pick the right cutoff so short
// sessions don't linger for the full long TTL. Runs hourly.
func RegisterSessionCleanupCron() {
	const logPrefix = "[Session Cleanup Cron] "

	err := cron.Schedule("0 * * * *", func() {
		s := db.NewSession()
		defer s.Close()

		now := time.Now()
		shortMaxAge := time.Duration(config.ServiceJWTTTL.GetInt64()) * time.Second
		longMaxAge := time.Duration(config.ServiceJWTTTLLong.GetInt64()) * time.Second

		// Delete short sessions older than ServiceJWTTTL
		// and long sessions older than ServiceJWTTTLLong
		deleted, err := s.
			Where("(is_long_session = ? AND last_active < ?) OR (is_long_session = ? AND last_active < ?)",
				false, now.Add(-shortMaxAge),
				true, now.Add(-longMaxAge)).
			Delete(&Session{})
		if err != nil {
			log.Errorf(logPrefix+"Error removing stale sessions: %s", err)
			return
		}
		if deleted > 0 {
			log.Debugf(logPrefix+"Deleted %d stale sessions", deleted)
		}

		if err := s.Commit(); err != nil {
			log.Errorf(logPrefix+"Could not commit: %s", err)
		}
	})
	if err != nil {
		log.Fatalf("Could not register session cleanup cron: %s", err)
	}
}
