package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"sort"
	"strings"
	"testing"
	"time"
)

// Opt-in probe: metadata alone does not establish real-time waveform access.
func TestRegionalStreamProbe(t *testing.T) {
	if os.Getenv("WEQ_TEST_REGIONAL_STREAM") == "" {
		t.Skip("network probe disabled")
	}
	networks := []string{"MX", "NU", "OV", "TC", "AM", "CM", "BT", "EC", "C", "C1", "BL", "RI", "PU"}
	if codes := os.Getenv("WEQ_PROBE_NETWORKS"); codes != "" {
		networks = strings.Split(codes, ",")
	}
	type probe struct {
		net      string
		stations []stationReading
		err      error
	}
	metadata := make(chan probe, len(networks))
	for _, n := range networks {
		go func(n string) {
			ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
			defer cancel()
			u := "https://service.earthscope.org/fdsnws/station/1/query?network=" + n + "&channel=BHZ,HHZ&level=channel&format=text&endafter=" + time.Now().UTC().Format("2006-01-02T15:04:05")
			b, err := replayHTTP(ctx, http.MethodGet, u, "", 16<<20)
			if err != nil {
				metadata <- probe{net: n, err: err}
				return
			}
			stations := []stationReading{}
			seen := map[string]bool{}
			for _, line := range strings.Split(string(b), "\n") {
				f := strings.Split(strings.TrimSpace(line), "|")
				if len(f) < 17 || (f[3] != "BHZ" && f[3] != "HHZ") || !seedCode.MatchString(f[1]) || f[16] != "" && f[16] < time.Now().UTC().Format("2006-01-02T15:04:05") {
					continue
				}
				if seen[f[1]] {
					continue
				}
				seen[f[1]] = true
				stations = append(stations, stationReading{ID: n + "." + f[1], Network: n, Station: f[1], Location: f[2], Channel: f[3]})
			}
			sort.Slice(stations, func(i, j int) bool { return stations[i].Station < stations[j].Station })
			if len(stations) > 2 {
				stations = stations[:2]
			}
			metadata <- probe{net: n, stations: stations}
		}(n)
	}
	type result struct {
		network, station, channel, status string
		age                               float64
	}
	results := make(chan result, 2*len(networks))
	total := 0
	for range networks {
		p := <-metadata
		if p.err != nil {
			t.Logf("%s metadata error: %v", p.net, p.err)
			continue
		}
		if len(p.stations) == 0 {
			t.Logf("%s no active BHZ/HHZ metadata", p.net)
			continue
		}
		for _, st := range p.stations {
			total++
			go func(st stationReading) {
				age, status := probeRegionalStation(st)
				results <- result{st.Network, st.Station, st.Channel, status, age}
			}(st)
		}
	}
	for i := 0; i < total; i++ {
		r := <-results
		t.Logf("%s.%s %s: %s (age %.1fs)", r.network, r.station, r.channel, r.status, r.age)
	}
}

func probeRegionalStation(st stationReading) (float64, string) {
	d := net.Dialer{Timeout: 12 * time.Second}
	conn, err := d.Dial("tcp", stationSeedLink)
	if err != nil {
		return 0, "connect: " + err.Error()
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(45 * time.Second))
	reader := bufio.NewReader(conn)
	for _, cmd := range []string{"STATION " + st.Station + " " + st.Network, "SELECT " + st.Channel + ".D", "DATA"} {
		if _, err = io.WriteString(conn, cmd+"\r\n"); err != nil {
			return 0, err.Error()
		}
		reply, e := reader.ReadString('\n')
		if e != nil {
			return 0, e.Error()
		}
		if strings.TrimSpace(reply) != "OK" {
			return 0, fmt.Sprintf("%s rejected: %s", cmd, strings.TrimSpace(reply))
		}
	}
	if _, err = io.WriteString(conn, "END\r\n"); err != nil {
		return 0, err.Error()
	}
	for {
		packet := make([]byte, 520)
		if _, err = io.ReadFull(reader, packet); err != nil {
			return 0, "no recent packet: " + err.Error()
		}
		if string(packet[:2]) != "SL" {
			return 0, "unexpected framing"
		}
		r, e := decodeStationRecord(packet[8:])
		if e != nil || r.ID != st.ID || r.Channel != st.Channel || r.Location != st.Location {
			continue
		}
		age := time.Since(time.UnixMilli(r.LastMS)).Seconds()
		if age >= -10 && age < 120 {
			return age, "LIVE"
		}
		return age, "stale waveform"
	}
}

func TestNamedStationProbe(t *testing.T) {
	if os.Getenv("WEQ_TEST_NAMED_STATIONS") != "1" {
		t.Skip("network probe disabled")
	}
	names := []string{"IU.AFI", "IU.RAR", "IU.HNR", "II.MSVF", "G.SSB", "G.ECH", "GE.BRNL", "GE.FLT1", "CH.BRANT", "CH.BNALP", "OE.KBA", "MN.TRI", "GR.GRA1", "CZ.HSKC", "PL.GKP", "AU.ARPS", "NZ.BKZ"}
	type result struct {
		id, channel, status string
		age                 float64
	}
	results := make(chan result, len(names))
	for _, id := range names {
		go func(id string) {
			parts := strings.Split(id, ".")
			ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
			defer cancel()
			u := "https://service.earthscope.org/fdsnws/station/1/query?network=" + parts[0] + "&station=" + parts[1] + "&channel=BHZ,HHZ&level=channel&format=text&endafter=" + time.Now().UTC().Format("2006-01-02T15:04:05")
			b, err := replayHTTP(ctx, "GET", u, "", 1<<20)
			if err != nil {
				results <- result{id: id, status: err.Error()}
				return
			}
			var st stationReading
			for _, line := range strings.Split(string(b), "\n") {
				f := strings.Split(strings.TrimSpace(line), "|")
				if len(f) >= 17 && (f[3] == "BHZ" || f[3] == "HHZ") && f[16] == "" {
					st = stationReading{ID: id, Network: f[0], Station: f[1], Location: f[2], Channel: f[3]}
					break
				}
			}
			if st.ID == "" {
				results <- result{id: id, status: "no active metadata"}
				return
			}
			age, status := probeRegionalStation(st)
			results <- result{id, st.Channel, status, age}
		}(id)
	}
	for range names {
		r := <-results
		t.Logf("%s %s %s age=%.1fs", r.id, r.channel, r.status, r.age)
	}
}
