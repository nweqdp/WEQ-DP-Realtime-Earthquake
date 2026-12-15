package main

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Experimental, read-only EarthScope station viewer. No earthquake detection
// or alert generation is performed from these raw digital counts.
type stationStream struct {
	mu                    sync.Mutex
	cancel                context.CancelFunc
	state                 stationSnapshot
	muteExperimentalAudio bool // Used by network tests.
}

type stationSnapshot struct {
	Running    bool                 `json:"running"`
	Status     string               `json:"status"`
	Stations   []stationReading     `json:"stations"`
	Candidates []detectionCandidate `json:"candidates"`
}

type stationReading struct {
	ID        string    `json:"id"`
	Network   string    `json:"network"`
	Station   string    `json:"station"`
	Location  string    `json:"location"`
	Channel   string    `json:"channel"`
	Lat       float64   `json:"lat"`
	Lon       float64   `json:"lon"`
	LastMS    int64     `json:"lastMs"`
	RMS       float64   `json:"rms"`
	Wave      []float64 `json:"wave"`
	TriggerMS int64     `json:"triggerMs"`
	// Full-rate samples are consumed locally and never sent to the UI.
	samples    []float64
	startMS    float64
	sampleRate float64
}

const stationMetadataURL = "https://service.earthscope.org/fdsnws/station/1/query?network=IU,II&channel=BHZ&level=channel&format=text&endafter=2020-01-01"
const regionalMetadataURL = "https://service.earthscope.org/fdsnws/station/1/query?network=MX,TC,C1,BL,RI,AU,NZ,G,GR,CZ,PL,IU&channel=BHZ,HHZ&level=channel&format=text"
const stationSeedLink = "rtserve.earthscope.org:18000"
const maxViewerStations = 64
const regionalStationsPerNetwork = 4

var regionalPreferred = map[string][]string{
	"MX": {"HPIG", "CCIG"}, "TC": {"DRK0"}, "C1": {"AC01", "AC04"},
	"BL": {"RCLB", "PMNB"}, "RI": {"LPCA"},
	"AU": {"ARPS", "ARMA"}, "NZ": {"BKZ", "BFZ"}, "G": {"SSB", "ECH"},
	"GR": {"GRA1"}, "CZ": {"HSKC", "DPC"}, "PL": {"GKP", "BEL"}, "IU": {"AFI", "RAR", "HNR"},
}
var regionalNetworkOrder = []string{"MX", "TC", "C1", "BL", "RI", "AU", "NZ", "G", "GR", "CZ", "PL", "IU"}
var regionalVerifiedChannels = map[string]string{
	"MX.HPIG": "BHZ", "MX.CCIG": "BHZ", "TC.DRK0": "HHZ", "C1.AC01": "BHZ",
	"C1.AC04": "BHZ", "BL.RCLB": "HHZ", "BL.PMNB": "HHZ", "RI.LPCA": "HHZ",
	"AU.ARPS": "BHZ", "AU.ARMA": "BHZ", "NZ.BKZ": "HHZ", "NZ.BFZ": "HHZ",
	"G.SSB": "BHZ", "G.ECH": "BHZ", "GR.GRA1": "BHZ", "CZ.HSKC": "HHZ", "CZ.DPC": "HHZ",
	"PL.GKP": "BHZ", "PL.BEL": "BHZ", "IU.AFI": "BHZ", "IU.RAR": "BHZ", "IU.HNR": "BHZ",
}

func inSupplementalRegion(network string, lat, lon float64) bool {
	switch network {
	case "AU":
		return lat >= -45 && lat <= -9 && lon >= 110 && lon <= 160
	case "NZ":
		return lat >= -48 && lat <= -30 && (lon >= 165 || lon <= -175)
	case "G", "GR", "CZ", "PL":
		return lat >= 35 && lat <= 60 && lon >= -12 && lon <= 30
	case "IU":
		return lat >= -30 && lat <= 30 && (lon >= 140 || lon <= -120)
	default:
		return true
	}
}

var seedCode = regexp.MustCompile(`^[A-Z0-9]{1,5}$`)

func (a *App) GetStationStreamSnapshot() stationSnapshot {
	s := &a.stations
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.state
	out.Stations = append([]stationReading{}, s.state.Stations...)
	out.Candidates = append([]detectionCandidate{}, s.state.Candidates...)
	return out // Wave slices are replaced, never mutated.
}

func (a *App) StartStationStream() error {
	s := &a.stations
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cancel != nil {
		return fmt.Errorf("station stream is already running or stopping")
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.cancel = cancel
	s.state = stationSnapshot{Running: true, Status: "Loading station metadata", Stations: []stationReading{}}
	go s.run(ctx)
	return nil
}

func (a *App) StopStationStream() {
	s := &a.stations
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cancel != nil {
		s.state.Status = "Stopping"
		s.cancel()
	}
}

func (s *stationStream) status(message string) {
	s.mu.Lock()
	s.state.Status = message
	s.mu.Unlock()
}

func (s *stationStream) run(ctx context.Context) {
	defer func() {
		s.mu.Lock()
		s.cancel()
		s.cancel = nil
		s.state.Running = false
		if ctx.Err() != nil && s.state.Status == "Stopping" {
			s.state.Status = "Stopped"
		}
		s.mu.Unlock()
	}()
	var stations []stationReading
	delay := time.Second
	for ctx.Err() == nil {
		if len(stations) == 0 {
			var err error
			stations, err = fetchViewerStations(ctx)
			if err != nil {
				s.status("Metadata unavailable: " + err.Error() + " · retrying")
				if !stationWait(ctx, delay) {
					return
				}
				if delay < 30*time.Second {
					delay *= 2
				}
				continue
			}
			s.mu.Lock()
			s.state.Stations = append([]stationReading{}, stations...)
			s.mu.Unlock()
		}
		s.status("Connecting to EarthScope SeedLink")
		err := s.readSeedLink(ctx, stations)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			s.status("SeedLink: " + err.Error() + " · reconnecting")
		}
		if !stationWait(ctx, delay) {
			return
		}
		if delay < 30*time.Second {
			delay *= 2
		}
	}
}

func stationWait(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}

func fetchViewerStations(ctx context.Context) ([]stationReading, error) {
	global, err := fetchStationMetadata(ctx, stationMetadataURL)
	if err != nil {
		return nil, err
	}
	stations, err := parseViewerStations(global)
	if err != nil {
		return nil, err
	}
	regional, err := fetchStationMetadata(ctx, regionalMetadataURL+"&endafter="+time.Now().UTC().Format("2006-01-02T15:04:05")+"&startbefore="+time.Now().UTC().Format("2006-01-02T15:04:05"))
	if err != nil {
		return nil, fmt.Errorf("regional metadata: %w", err)
	}
	extra, err := parseRegionalStations(regional)
	if err != nil {
		return nil, err
	}
	// A Pacific IU station may also appear in the global sample. Keep the
	// regional channel and subscribe only once.
	seen := map[string]bool{}
	for _, st := range extra {
		seen[st.ID] = true
	}
	merged := make([]stationReading, 0, len(stations)+len(extra))
	for _, st := range stations {
		if !seen[st.ID] {
			merged = append(merged, st)
		}
	}
	return append(merged, extra...), nil
}

func fetchStationMetadata(ctx context.Context, endpoint string) (io.Reader, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	client := &http.Client{Timeout: 30 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, (16<<20)+1))
	if err != nil {
		return nil, err
	}
	if len(b) > 16<<20 {
		return nil, fmt.Errorf("station metadata exceeds size limit")
	}
	return bytes.NewReader(b), nil
}

// Reserve regional slots independently of the global sample. Prefer stations
// that delivered recent records in the explicit SeedLink probe.
func parseRegionalStations(r io.Reader) ([]stationReading, error) {
	byID := map[string]stationReading{}
	scan := bufio.NewScanner(r)
	scan.Buffer(make([]byte, 4096), 1<<20)
	for scan.Scan() {
		f := strings.Split(strings.TrimSpace(scan.Text()), "|")
		if len(f) < 17 || (f[3] != "BHZ" && f[3] != "HHZ") || !seedCode.MatchString(f[0]) || !seedCode.MatchString(f[1]) {
			continue
		}
		if _, ok := regionalPreferred[f[0]]; !ok {
			continue
		}
		if f[16] != "" {
			end, e := time.Parse("2006-01-02T15:04:05", strings.Split(f[16], ".")[0])
			if e != nil || end.Before(time.Now()) {
				continue
			}
		}
		lat, e1 := strconv.ParseFloat(f[4], 64)
		lon, e2 := strconv.ParseFloat(f[5], 64)
		if e1 != nil || e2 != nil || math.IsNaN(lat) || math.IsNaN(lon) || math.Abs(lat) > 90 || math.Abs(lon) > 180 {
			continue
		}
		if !inSupplementalRegion(f[0], lat, lon) {
			continue
		}
		id := f[0] + "." + f[1]
		old, ok := byID[id]
		preferred := regionalVerifiedChannels[id]
		if preferred != "" && f[3] != preferred {
			continue
		}
		if ok && (old.Channel == "BHZ" && f[3] != "BHZ" || old.Channel == f[3] && (old.Location == "00" || old.Location == "" && f[2] != "00")) {
			continue
		}
		byID[id] = stationReading{ID: id, Network: f[0], Station: f[1], Location: f[2], Channel: f[3], Lat: lat, Lon: lon}
	}
	if err := scan.Err(); err != nil {
		return nil, err
	}
	out := []stationReading{}
	for _, network := range regionalNetworkOrder {
		group := []stationReading{}
		for _, st := range byID {
			if st.Network == network {
				group = append(group, st)
			}
		}
		rank := func(st stationReading) int {
			for i, id := range regionalPreferred[network] {
				if st.Station == id {
					return i
				}
			}
			return 100
		}
		sort.Slice(group, func(i, j int) bool {
			a, b := rank(group[i]), rank(group[j])
			if a != b {
				return a < b
			}
			if group[i].Lon != group[j].Lon {
				return group[i].Lon < group[j].Lon
			}
			return group[i].ID < group[j].ID
		})
		n := len(group)
		if n > regionalStationsPerNetwork {
			n = regionalStationsPerNetwork
		}
		preferred := 0
		for preferred < n && rank(group[preferred]) < 100 {
			preferred++
		}
		out = append(out, group[:preferred]...)
		remaining := group[preferred:]
		for i := 0; i < n-preferred; i++ {
			out = append(out, remaining[i*len(remaining)/(n-preferred)])
		}
	}
	return out, nil
}

func parseViewerStations(r io.Reader) ([]stationReading, error) {
	byID := map[string]stationReading{}
	scan := bufio.NewScanner(r)
	scan.Buffer(make([]byte, 4096), 1<<20)
	for scan.Scan() {
		line := strings.TrimSpace(scan.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		f := strings.Split(line, "|")
		if len(f) < 17 || f[3] != "BHZ" || !seedCode.MatchString(f[0]) || !seedCode.MatchString(f[1]) {
			continue
		}
		if f[16] != "" {
			end, err := time.Parse("2006-01-02T15:04:05", strings.Split(f[16], ".")[0])
			if err != nil || end.Before(time.Now()) {
				continue
			}
		}
		lat, e1 := strconv.ParseFloat(f[4], 64)
		lon, e2 := strconv.ParseFloat(f[5], 64)
		if e1 != nil || e2 != nil || math.IsNaN(lat) || math.IsNaN(lon) || math.Abs(lat) > 90 || math.Abs(lon) > 180 {
			continue
		}
		id := f[0] + "." + f[1]
		old, ok := byID[id]
		// Prefer location 00, then blank, then the first available channel.
		if ok && (old.Location == "00" || (old.Location == "" && f[2] != "00")) {
			continue
		}
		byID[id] = stationReading{ID: id, Network: f[0], Station: f[1], Location: f[2], Channel: f[3], Lat: lat, Lon: lon}
	}
	if err := scan.Err(); err != nil {
		return nil, err
	}
	all := make([]stationReading, 0, len(byID))
	for _, v := range byID {
		all = append(all, v)
	}
	sort.Slice(all, func(i, j int) bool {
		if all[i].Lon == all[j].Lon {
			return all[i].ID < all[j].ID
		}
		return all[i].Lon < all[j].Lon
	})
	if len(all) == 0 {
		return nil, fmt.Errorf("no active IU/II BHZ stations returned")
	}
	if len(all) > maxViewerStations {
		sample := make([]stationReading, 0, maxViewerStations)
		for i := 0; i < maxViewerStations; i++ {
			sample = append(sample, all[i*len(all)/maxViewerStations])
		}
		all = sample
	}
	return all, nil
}

func (s *stationStream) readSeedLink(ctx context.Context, stations []stationReading) error {
	d := net.Dialer{Timeout: 15 * time.Second}
	conn, err := d.DialContext(ctx, "tcp", stationSeedLink)
	if err != nil {
		return err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	reader := bufio.NewReader(conn)
	command := func(cmd string) error {
		_ = conn.SetDeadline(time.Now().Add(15 * time.Second))
		if _, err := io.WriteString(conn, cmd+"\r\n"); err != nil {
			return err
		}
		reply, err := reader.ReadString('\n')
		if err != nil {
			return err
		}
		if strings.TrimSpace(reply) != "OK" {
			return seedLinkRejection{fmt.Sprintf("%s rejected: %s", cmd, strings.TrimSpace(reply))}
		}
		return nil
	}
	subscribed := 0
	for _, st := range stations {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err := command("STATION " + st.Station + " " + st.Network); err != nil {
			if _, ok := err.(seedLinkRejection); ok {
				continue
			}
			return err
		}
		// Three-character selector accepts all locations; filter locally to the
		// metadata location so distinct instruments never share a waveform.
		if err := command("SELECT " + st.Channel + ".D"); err != nil {
			if _, ok := err.(seedLinkRejection); ok {
				continue
			}
			return err
		}
		if err := command("DATA"); err != nil {
			if _, ok := err.(seedLinkRejection); ok {
				continue
			}
			return err
		}
		subscribed++
	}
	if subscribed == 0 {
		return fmt.Errorf("no station subscriptions accepted")
	}
	if _, err := io.WriteString(conn, "END\r\n"); err != nil {
		return err
	}
	s.status(fmt.Sprintf("Streaming · %d/%d station subscriptions accepted", subscribed, len(stations)))
	index := make(map[string]int, len(stations))
	detector := newExperimentalDetector(stations)
	magnitudes := newMagnitudeBuffer()
	sounds := make(chan struct{}, 32)
	if !s.muteExperimentalAudio {
		go func() {
			for {
				select {
				case <-ctx.Done():
					return
				case <-sounds:
					if _, err := playAlertAudio("experimentalDetection"); err != nil {
						log.Printf("experimental detection audio: %v", err)
					}
				}
			}
		}()
	}
	heard := map[string]int64{}
	for i, st := range stations {
		index[st.ID] = i
	}
	for {
		_ = conn.SetReadDeadline(time.Now().Add(90 * time.Second))
		packet := make([]byte, 520) // SeedLink 3 header + miniSEED 2 record
		if _, err := io.ReadFull(reader, packet); err != nil {
			return err
		}
		if string(packet[:2]) != "SL" {
			return fmt.Errorf("unexpected packet framing")
		}
		reading, err := decodeStationRecord(packet[8:])
		if err != nil {
			continue
		} // Unsupported records do not interrupt the stream.
		i, ok := index[reading.ID]
		if !ok || reading.Location != stations[i].Location || reading.Channel != stations[i].Channel {
			continue
		}
		reading.Lat, reading.Lon = stations[i].Lat, stations[i].Lon
		now := time.Now()
		magnitudes.add(reading)
		trigger, _ := detector.process(reading, now)
		magnitudes.tick(ctx, detector, now.UnixMilli())
		candidates := append([]detectionCandidate{}, detector.candidates...)
		// Live experimental detections sound once per event. Revisions and
		// historical replay never enqueue audio.
		for _, c := range candidates {
			if s.muteExperimentalAudio {
				break
			}
			if _, ok := heard[c.ID]; ok {
				continue
			}
			select {
			case sounds <- struct{}{}:
				heard[c.ID] = now.UnixMilli()
			default:
				log.Print("experimental detection audio queue full")
			}
		}
		for id, at := range heard {
			if now.UnixMilli()-at > 1200000 {
				delete(heard, id)
			}
		}
		s.mu.Lock()
		if i < len(s.state.Stations) {
			st := &s.state.Stations[i]
			if reading.LastMS > st.LastMS {
				st.LastMS, st.RMS, st.Wave = reading.LastMS, reading.RMS, reading.Wave
			}
			if trigger > st.TriggerMS {
				st.TriggerMS = trigger
			}
		}
		s.state.Candidates = candidates
		s.mu.Unlock()
	}
}

type seedLinkRejection struct{ message string }

func (e seedLinkRejection) Error() string { return e.message }
