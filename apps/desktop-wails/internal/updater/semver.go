package updater

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// Semver represents a parsed Semantic Versioning 2.0.0 version.
type Semver struct {
	Major      int
	Minor      int
	Patch      int
	Prerelease []string
	Build      string
}

// ParseSemver parses a SemVer 2.0.0 string with an optional leading "v"/"V" prefix.
func ParseSemver(raw string) (Semver, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return Semver{}, errors.New("empty semver string")
	}
	if s[0] == 'v' || s[0] == 'V' {
		s = s[1:]
	}
	if s == "" {
		return Semver{}, fmt.Errorf("invalid semver %q", raw)
	}

	var build string
	if idx := strings.IndexByte(s, '+'); idx >= 0 {
		build = s[idx+1:]
		if build == "" {
			return Semver{}, fmt.Errorf("invalid semver %q: empty build metadata", raw)
		}
		s = s[:idx]
	}

	var prerelease []string
	if idx := strings.IndexByte(s, '-'); idx >= 0 {
		preRaw := s[idx+1:]
		if preRaw == "" {
			return Semver{}, fmt.Errorf("invalid semver %q: empty prerelease", raw)
		}
		prerelease = strings.Split(preRaw, ".")
		for _, id := range prerelease {
			if id == "" {
				return Semver{}, fmt.Errorf("invalid semver %q: empty prerelease identifier", raw)
			}
		}
		s = s[:idx]
	}

	parts := strings.Split(s, ".")
	if len(parts) != 3 {
		return Semver{}, fmt.Errorf("invalid semver %q: expected major.minor.patch", raw)
	}

	major, err := parseNonNegativeInt(parts[0])
	if err != nil {
		return Semver{}, fmt.Errorf("invalid semver %q: invalid major: %w", raw, err)
	}
	minor, err := parseNonNegativeInt(parts[1])
	if err != nil {
		return Semver{}, fmt.Errorf("invalid semver %q: invalid minor: %w", raw, err)
	}
	patch, err := parseNonNegativeInt(parts[2])
	if err != nil {
		return Semver{}, fmt.Errorf("invalid semver %q: invalid patch: %w", raw, err)
	}

	return Semver{
		Major:      major,
		Minor:      minor,
		Patch:      patch,
		Prerelease: prerelease,
		Build:      build,
	}, nil
}

// CompareSemver compares two SemVer strings according to SemVer 2.0.0 precedence.
// Returns -1 if a < b, 0 if a == b, and 1 if a > b.
func CompareSemver(a, b string) (int, error) {
	va, err := ParseSemver(a)
	if err != nil {
		return 0, err
	}
	vb, err := ParseSemver(b)
	if err != nil {
		return 0, err
	}
	return compareParsedSemver(va, vb), nil
}

func compareParsedSemver(a, b Semver) int {
	if a.Major != b.Major {
		return compareInts(a.Major, b.Major)
	}
	if a.Minor != b.Minor {
		return compareInts(a.Minor, b.Minor)
	}
	if a.Patch != b.Patch {
		return compareInts(a.Patch, b.Patch)
	}

	aHasPre := len(a.Prerelease) > 0
	bHasPre := len(b.Prerelease) > 0
	if !aHasPre && !bHasPre {
		return 0
	}
	if !aHasPre && bHasPre {
		return 1
	}
	if aHasPre && !bHasPre {
		return -1
	}

	limit := len(a.Prerelease)
	if len(b.Prerelease) < limit {
		limit = len(b.Prerelease)
	}
	for i := 0; i < limit; i++ {
		cmp := comparePrereleaseIdent(a.Prerelease[i], b.Prerelease[i])
		if cmp != 0 {
			return cmp
		}
	}
	return compareInts(len(a.Prerelease), len(b.Prerelease))
}

func comparePrereleaseIdent(a, b string) int {
	if a == b {
		return 0
	}
	aNum := isAllDigits(a)
	bNum := isAllDigits(b)
	switch {
	case aNum && bNum:
		return compareNumericStrings(a, b)
	case aNum && !bNum:
		return -1
	case !aNum && bNum:
		return 1
	default:
		if a < b {
			return -1
		}
		return 1
	}
}

func compareNumericStrings(a, b string) int {
	na := strings.TrimLeft(a, "0")
	nb := strings.TrimLeft(b, "0")
	if len(na) != len(nb) {
		return compareInts(len(na), len(nb))
	}
	if na < nb {
		return -1
	}
	if na > nb {
		return 1
	}
	return 0
}

func parseNonNegativeInt(s string) (int, error) {
	if !isAllDigits(s) {
		return 0, fmt.Errorf("not a non-negative integer %q", s)
	}
	v, err := strconv.Atoi(s)
	if err != nil || v < 0 {
		return 0, fmt.Errorf("invalid integer %q", s)
	}
	return v, nil
}

func isAllDigits(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func compareInts(a, b int) int {
	if a < b {
		return -1
	}
	if a > b {
		return 1
	}
	return 0
}
