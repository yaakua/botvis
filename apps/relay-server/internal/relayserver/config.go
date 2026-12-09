package relayserver

import (
	"os"
	"strconv"
	"strings"
	"time"
)

// Config defines runtime settings for a standalone Botvis relay node.
type Config struct {
	Region            string
	Label             string
	PublicURL         string
	ListenAddr        string
	SharedSecret      string
	HeartbeatInterval time.Duration
	RequestTimeout    time.Duration
	MaxBodyBytes      int64
	OTAUpdatesDir     string
}

// DefaultConfig returns sensible defaults for a relay node.
func DefaultConfig() Config {
	return Config{
		Region:            "global",
		Label:             "海外",
		ListenAddr:        ":8080",
		HeartbeatInterval: 15 * time.Second,
		RequestTimeout:    60 * time.Second,
		MaxBodyBytes:      64 << 20, // 64 MiB
	}
}

// ConfigFromEnv loads relay configuration from environment variables.
func ConfigFromEnv() Config {
	cfg := DefaultConfig()
	if v := strings.TrimSpace(os.Getenv("RELAY_REGION")); v != "" {
		cfg.Region = strings.ToLower(v)
	}
	if v := strings.TrimSpace(os.Getenv("RELAY_LABEL")); v != "" {
		cfg.Label = v
	} else {
		cfg.Label = defaultLabelForRegion(cfg.Region)
	}
	if v := strings.TrimSpace(os.Getenv("RELAY_PUBLIC_URL")); v != "" {
		cfg.PublicURL = strings.TrimRight(v, "/")
	}
	if v := strings.TrimSpace(os.Getenv("RELAY_LISTEN_ADDR")); v != "" {
		cfg.ListenAddr = v
	}
	cfg.SharedSecret = strings.TrimSpace(os.Getenv("RELAY_SHARED_SECRET"))

	if v := strings.TrimSpace(os.Getenv("RELAY_HEARTBEAT_INTERVAL_MS")); v != "" {
		if ms, err := strconv.Atoi(v); err == nil && ms > 0 {
			cfg.HeartbeatInterval = time.Duration(ms) * time.Millisecond
		}
	}
	if v := strings.TrimSpace(os.Getenv("RELAY_REQUEST_TIMEOUT_SEC")); v != "" {
		if sec, err := strconv.Atoi(v); err == nil && sec > 0 {
			cfg.RequestTimeout = time.Duration(sec) * time.Second
		}
	}
	cfg.OTAUpdatesDir = strings.TrimSpace(os.Getenv("RELAY_OTA_DIR"))
	return cfg
}

func defaultLabelForRegion(region string) string {
	switch strings.ToLower(strings.TrimSpace(region)) {
	case "cn":
		return "中国"
	case "hk":
		return "香港"
	case "global", "us", "eu", "sg", "jp":
		return "海外"
	default:
		if region == "" {
			return "海外"
		}
		return region
	}
}

func (c Config) normalized() Config {
	out := c
	if strings.TrimSpace(out.Region) == "" {
		out.Region = "global"
	}
	out.Region = strings.ToLower(strings.TrimSpace(out.Region))
	if strings.TrimSpace(out.Label) == "" {
		out.Label = defaultLabelForRegion(out.Region)
	}
	out.PublicURL = strings.TrimRight(strings.TrimSpace(out.PublicURL), "/")
	if strings.TrimSpace(out.ListenAddr) == "" {
		out.ListenAddr = ":8080"
	}
	if out.HeartbeatInterval <= 0 {
		out.HeartbeatInterval = 15 * time.Second
	}
	if out.RequestTimeout <= 0 {
		out.RequestTimeout = 60 * time.Second
	}
	if out.MaxBodyBytes <= 0 {
		out.MaxBodyBytes = 64 << 20
	}
	out.OTAUpdatesDir = strings.TrimSpace(out.OTAUpdatesDir)
	return out
}
