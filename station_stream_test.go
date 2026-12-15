package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"os"
	"strings"
	"testing"
	"time"
)

func TestStationMetadata(t *testing.T) {
	input := "#header\nIU|ANMO|10|BHZ|34|-106|0|0|0|-90|sensor|1|1|m/s|20|2020-01-01T00:00:00|\n" +
		"IU|ANMO|00|BHZ|34|-106|0|0|0|-90|sensor|1|1|m/s|20|2020-01-01T00:00:00|\n"
	stations, err := parseViewerStations(strings.NewReader(input))
	if err != nil || len(stations) != 1 || stations[0].ID != "IU.ANMO" || stations[0].Location != "00" {
		t.Fatalf("%+v %v", stations, err)
	}
}

func TestRegionalStationSelection(t *testing.T) {
	input := "TC|DRK0||HHZ|9|-83|0|0|0|-90|sensor|1|1|m/s|100|2010-01-01T00:00:00|\n" +
		"TC|DRK0||BHZ|9|-83|0|0|0|-90|sensor|1|1|m/s|20|2010-01-01T00:00:00|\n" +
		"XX|TEST||BHZ|9|-83|0|0|0|-90|sensor|1|1|m/s|20|2010-01-01T00:00:00|\n"
	stations, err := parseRegionalStations(strings.NewReader(input))
	if err != nil || len(stations) != 1 || stations[0].ID != "TC.DRK0" || stations[0].Channel != "HHZ" {
		t.Fatalf("%+v %v", stations, err)
	}
}

func TestRegionalViewerLive(t *testing.T) {
	if os.Getenv("WEQ_TEST_REGIONAL_VIEWER") != "1" {
		t.Skip("live network test disabled")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	stations, err := fetchViewerStations(ctx)
	if err != nil {
		t.Fatal(err)
	}
	s := stationStream{muteExperimentalAudio: true, state: stationSnapshot{Stations: append([]stationReading{}, stations...)}}
	done := make(chan error, 1)
	go func() { done <- s.readSeedLink(ctx, stations) }()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case err := <-done:
			t.Fatalf("stream ended: %v", err)
		case <-ctx.Done():
			s.mu.Lock()
			for _, st := range s.state.Stations {
				if st.Network != "IU" && st.Network != "II" {
					t.Logf("%s %s loc=%s last=%d", st.ID, st.Channel, st.Location, st.LastMS)
				}
			}
			s.mu.Unlock()
			t.Fatal("timed out waiting for regional streams")
		case <-ticker.C:
			s.mu.Lock()
			live := map[string]bool{}
			for _, st := range s.state.Stations {
				if _, regional := regionalPreferred[st.Network]; regional && st.LastMS > 0 && time.Since(time.UnixMilli(st.LastMS)) < 120*time.Second {
					live[st.Network] = true
				}
			}
			s.mu.Unlock()
			complete := true
			for _, network := range regionalNetworkOrder {
				if !live[network] {
					complete = false
					break
				}
			}
			if complete {
				t.Logf("live networks: %v", live)
				cancel()
				<-done
				return
			}
		}
	}
}

func TestSteimRecord(t *testing.T) {
	b := make([]byte, 512)
	copy(b[8:20], "ANMO 00B HZ ") // Set the fixed-width fields explicitly below.
	copy(b[8:13], "ANMO ")
	copy(b[13:15], "00")
	copy(b[15:18], "BHZ")
	copy(b[18:20], "IU")
	put := func(i int, v uint16) { binary.BigEndian.PutUint16(b[i:], v) }
	put(20, 2026)
	put(22, 100)
	put(30, 4)
	put(32, 20)
	put(34, 1)
	put(44, 64)
	put(46, 48)
	put(48, 1000)
	b[52] = 11
	b[53] = 1
	b[54] = 9
	binary.BigEndian.PutUint32(b[64:], 1<<24)
	binary.BigEndian.PutUint32(b[68:], 100)
	binary.BigEndian.PutUint32(b[72:], 106)
	copy(b[76:], []byte{0, 1, 2, 3})
	st, err := decodeStationRecord(b)
	if err != nil {
		t.Fatal(err)
	}
	if st.ID != "IU.ANMO" || len(st.Wave) != 4 || st.RMS <= 0 {
		t.Fatalf("%+v", st)
	}
	samples, err := decodeSteim(b[64:], 4, 11, binary.BigEndian)
	if err != nil || !bytes.Equal([]byte{byte(samples[0]), byte(samples[1]), byte(samples[2]), byte(samples[3])}, []byte{100, 101, 103, 106}) {
		t.Fatalf("%v %v", samples, err)
	}
}

// Opt-in network smoke test. It never starts the app or publishes a build.
func TestEarthScopeLive(t *testing.T) {
	if os.Getenv("WEQ_TEST_EARTHSCOPE") != "1" {
		t.Skip("live network test disabled")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	stations, err := fetchViewerStations(ctx)
	if err != nil {
		t.Fatal(err)
	}
	s := stationStream{muteExperimentalAudio: true, state: stationSnapshot{Stations: append([]stationReading{}, stations...)}}
	done := make(chan error, 1)
	go func() { done <- s.readSeedLink(ctx, stations) }()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case err := <-done:
			t.Fatalf("stream ended before data: %v", err)
		case <-ctx.Done():
			t.Fatal("no decoded live records before timeout")
		case <-ticker.C:
			s.mu.Lock()
			n := 0
			for _, st := range s.state.Stations {
				if st.LastMS > 0 {
					n++
				}
			}
			s.mu.Unlock()
			if n > 0 {
				t.Logf("%d/%d stations returned decoded records", n, len(stations))
				cancel()
				<-done
				return
			}
		}
	}
}
