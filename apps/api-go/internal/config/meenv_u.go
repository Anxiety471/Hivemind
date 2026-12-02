package config

import (
	"net/netip"
	"strconv"
	"strings"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/jstext"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/whatwgurl"
)

const (
	mib = 1024 * 1024
	// attachmentMaxBytes is ATTACHMENT_MAX_BYTES, what the RPC upload limit is without
	// MAX_UPLOAD_SIZE_MB; fileUploadDefaultBytes is FILE_UPLOAD_MAX_BYTES and
	// fileUploadCeilingMB is FILE_UPLOAD_MAX_CEILING_BYTES in MiB (packages/contracts/src/
	// threads/attachments.ts).
	attachmentMaxBytes     = 10 * mib
	fileUploadDefaultBytes = 250 * mib
	fileUploadCeilingMB    = 2000
	// maxUploadMB is Math.floor(Number.MAX_SAFE_INTEGER / (2 * 1024 * 1024)): the largest MiB
	// count uploadSizeFromEnv accepts.
	maxUploadMB = 4294967295
)

// MobileLink is one entry of env.mobileApp (parseMobileAppLinks): the build a platform is
// offered. The entries keep the order TypeScript builds the object in, which is the order its
// JSON keys come out in.
type MobileLink struct {
	Platform string
	Target   string
}

// mobileAppDownloadPath is MOBILE_APP_ANDROID_DOWNLOAD_PATH: where the API streams a stored APK.
const mobileAppDownloadPath = "/api/account/mobile-app/android"

// uploadLimits is uploadSizeFromEnv and fileUploadSizeFromEnv (packages/core/src/messages/
// attachments.ts:58,76). unknown is true for a value TypeScript refuses to start on: the API is
// not running with it, so `me` declines instead of guessing.
func uploadLimits(upload, fileUpload string) (maxUpload, maxFileUpload int64, unknown bool) {
	maxUpload = attachmentMaxBytes
	if trimmed := jstext.Trim(upload); trimmed != "" {
		megabytes, ok := wholeMegabytes(trimmed, maxUploadMB)
		if !ok {
			return attachmentMaxBytes, fileUploadDefaultBytes, true
		}
		maxUpload = megabytes * mib
	}
	if trimmed := jstext.Trim(fileUpload); trimmed != "" {
		megabytes, ok := wholeMegabytes(trimmed, fileUploadCeilingMB)
		if !ok {
			return maxUpload, fileUploadDefaultBytes, true
		}
		return maxUpload, megabytes * mib, false
	}
	return maxUpload, max(int64(fileUploadDefaultBytes), maxUpload), false
}

// wholeMegabytes is /^\d+$/ then a positive safe integer no larger than limit.
func wholeMegabytes(value string, limit int64) (int64, bool) {
	if !digitsOnly(value) {
		return 0, false
	}
	parsed, err := strconv.ParseUint(value, 10, 64)
	if err != nil || parsed == 0 || parsed > uint64(limit) {
		return 0, false
	}
	return int64(parsed), true
}

// mobileAppLinks is parseMobileAppLinks plus env.ts's MOBILE_APP_ANDROID_FILE override
// (apps/api/src/env.ts:206,306): an operator link must be an https:// URL without credentials, kept
// as the trimmed text; a stored APK makes Android the download path. A link TypeScript refuses
// to start on is reported as unknown.
func mobileAppLinks(lookup func(string) (string, bool)) ([]MobileLink, bool) {
	var links []MobileLink
	for _, platform := range []struct{ name, variable string }{{"android", "MOBILE_APP_ANDROID_URL"}, {"ios", "MOBILE_APP_IOS_URL"}} {
		raw := lookupValue(lookup, platform.variable)
		trimmed := jstext.Trim(raw)
		if trimmed == "" {
			continue
		}
		if len(jstext.Units(trimmed)) > 2048 {
			return nil, true
		}
		parsed, err := whatwgurl.Parse(trimmed)
		if err != nil || parsed.Protocol() != "https:" || parsed.Username() != "" || parsed.Password() != "" {
			return nil, true
		}
		links = append(links, MobileLink{Platform: platform.name, Target: trimmed})
	}
	if jstext.Trim(lookupValue(lookup, "MOBILE_APP_ANDROID_FILE")) == "" {
		return links, false
	}
	for index := range links {
		if links[index].Platform == "android" {
			links[index].Target = mobileAppDownloadPath
			return links, false
		}
	}
	return append(links, MobileLink{Platform: "android", Target: mobileAppDownloadPath}), false
}

// driveURL is parseExtraAuthOrigins(DRIVE_URL)[0] (apps/api/src/env.ts:406): the first entry of
// the list that is a bare origin served over https, or over http on a private network host.
// unknown is true when an entry's answer depends on a rule this port does not reproduce (which
// http hosts count as private networks): only loopback is decided here.
func driveURL(value string) (string, bool) {
	for _, entry := range strings.FieldsFunc(value, func(r rune) bool { return r == ',' || jstext.IsSpace(r) }) {
		parsed, err := whatwgurl.Parse(entry)
		if err != nil {
			continue
		}
		if parsed.Pathname() != "/" || parsed.Search() != "" || parsed.Hash() != "" ||
			parsed.Username() != "" || parsed.Password() != "" {
			continue
		}
		switch parsed.Protocol() {
		case "https:":
			return parsed.Origin(), false
		case "http:":
			if isLoopbackURLHost(parsed.Hostname()) {
				return parsed.Origin(), false
			}
			return "", true
		}
	}
	return "", false
}

// isLoopbackURLHost is the part of isPrivateNetworkHost this port is sure of for a URL hostname:
// localhost, 127.0.0.0/8 and ::1.
func isLoopbackURLHost(hostname string) bool {
	host := strings.TrimSuffix(strings.TrimPrefix(hostname, "["), "]")
	if host == "localhost" {
		return true
	}
	address, err := netip.ParseAddr(host)
	return err == nil && address.IsLoopback() && !address.Is4In6()
}

// analyticsActive is the negation of createProductAnalytics' first line (packages/adapters/src/
// analytics/product-analytics.ts:11): any provider but none or nothing may produce a client.
func analyticsActive(provider string) bool {
	return provider != "" && provider != "none"
}

// workActivities is apnsVoipConfig's first check (packages/adapters/src/calls/apns-voip-config.ts:
// 8): the key variables all unset means no config and no WorkActivities. Anything else either
// builds one or stops the API from starting.
func workActivities(lookup func(string) (string, bool)) bool {
	for _, name := range []string{"APNS_VOIP_KEY_ID", "APNS_VOIP_TEAM_ID", "APNS_VOIP_PRIVATE_KEY"} {
		if lookupValue(lookup, name) != "" {
			return true
		}
	}
	return false
}
