package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Public SeedLink services supplied by the user. Streams are opened only when
// the user explicitly presses Connect all in the station manager.
var stationProviders = []stationProvider{
	{"auspass", "AusPass", "auspass.edu.au", 18000},
	{"geofon", "GEOFON · GFZ", "geofon.gfz-potsdam.de", 18000},
	{"geonet", "GeoNet", "link.geonet.org.nz", 18000},
	{"ida", "IDA Project", "rtserve.ida.ucsd.edu", 18000},
	{"ifz", "IFZ", "data.ifz.ru", 18000},
	{"earthscope", "IRIS DMC · EarthScope", "rtserve.earthscope.org", 18000},
	{"jamaseis", "IRIS Jamaseis", "jamaseis.iris.edu", 18000},
	{"isnet", "ISNET", "185.15.171.86", 18000},
	{"obsebre", "OBSEBRE", "obsebre.es", 18000},
	{"ogs", "OGS", "nam.ogs.it", 18000},
	{"oklahoma", "Oklahoma University", "rtserve.ou.edu", 18000},
	{"redsismica", "Red Sismica Baru", "helis.redsismicabaru.com", 18000},
	{"resif", "RESIF", "rtserve.resif.fr", 18000},
	{"scsn", "SCSN · USC", "eeyore.seis.sc.edu", 6382},
	{"ird", "Seisme IRD", "rtserve.ird.nc", 18000},
	{"snac", "SNAC · NOA", "snac.gein.noa.gr", 18000},
	{"ufrn", "UFRN", "sislink.geofisica.ufrn.br", 18000},
	{"evora", "Universidade de Évora", "clv-cge.uevora.pt", 18000},
	{"upr", "UPR", "worm.uprm.edu", 18000},
	{"nrcan", "NRCan", "earthquakescanada.nrcan.gc.ca", 18000},
	{"usgs", "USGS", "cwbpub.cr.usgs.gov", 18000},
	{"bgr", "BGR", "eida.bgr.de", 18000},
	{"ens", "ENS", "ephesite.ens.fr", 18000},
	{"helsinki", "Helsinki", "finseis.seismo.helsinki.fi", 18000},
	{"haiti", "Haiti", "ayiti.unice.fr", 18000},
	{"icgc", "ICGC", "ws.icgc.cat", 18000},
	{"ipgp", "IPGP", "rtserver.ipgp.fr", 18000},
	{"texnet", "TexNet", "rtserve.beg.utexas.edu", 18000},
	{"lmu", "LMU", "erde.geophysik.uni-muenchen.de", 18000},
	{"niggg", "NIGGG", "195.96.231.100", 18000},
	{"orfeus", "ORFEUS", "eida.orfeus-eu.org", 18000},
	{"plsn", "PLSN · IGF Poland", "hudson.igf.edu.pl", 18000},
	{"sanet", "SANET", "147.213.113.73", 18000},
	{"thai", "Thai Meteorological Department", "119.46.126.38", 18000},
	{"unical", "Università della Calabria", "www.sismocal.org", 18000},
	{"antilles", "Université des Antilles", "seedsrv0.ovmp.martinique.univ-ag.fr", 18000},
	{"rsis", "RSIS", "rsis1.on.br", 18000},
	{"usp", "USP · IAG", "seisrequest.iag.usp.br", 18000},
	{"csn-chile", "CSN · University of Chile", "eew.csn.uchile.cl", 18000},
}

type stationProvider struct {
	ID, Name, Host string
	Port           int
}

type liveStation struct {
	ID        string  `json:"id"`
	Network   string  `json:"network"`
	Code      string  `json:"code"`
	Channel   string  `json:"channel"`
	Provider  string  `json:"provider"`
	Level     int     `json:"level"`
	Latitude  float64 `json:"latitude,omitempty"`
	Longitude float64 `json:"longitude,omitempty"`
	Located   bool    `json:"located"`
	Packets   uint64  `json:"packets"`
	LastSeen  string  `json:"lastSeen"`
}

type stationUpdate struct {
	ProviderID string                  `json:"providerId"`
	Provider   string                  `json:"provider"`
	State      string                  `json:"state"`
	Message    string                  `json:"message"`
	Packets    uint64                  `json:"packets"`
	Stations   []liveStation           `json:"stations"`
	Providers  []stationProviderUpdate `json:"providers"`
}

type stationProviderUpdate struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	State   string `json:"state"`
	Message string `json:"message"`
	Packets uint64 `json:"packets"`
}

type stationLookup struct{ ID, Network, Code string }

// GetStationProviders returns the explicitly supported public SeedLink list.
func (a *App) GetStationProviders() string {
	b, _ := json.Marshal(stationProviders)
	return string(b)
}

func (a *App) GetStationSnapshot() string {
	a.stationMu.Lock()
	defer a.stationMu.Unlock()
	b, _ := json.Marshal(a.stationState)
	return string(b)
}

// StartAllStationStreams opens one connection to each configured provider.
func (a *App) StartAllStationStreams() error {
	ids := make([]string, 0, len(stationProviders))
	for _, provider := range stationProviders {
		ids = append(ids, provider.ID)
	}
	return a.startStationStreams(ids)
}

// StartStationStream adds or restarts one provider without stopping others.
func (a *App) StartStationStream(id string) error {
	var provider *stationProvider
	for i := range stationProviders {
		if stationProviders[i].ID == id {
			provider = &stationProviders[i]
			break
		}
	}
	if provider == nil {
		return fmt.Errorf("unknown seismic data provider")
	}
	if a.ctx == nil {
		return fmt.Errorf("station service is not ready")
	}
	return a.startStationStreams([]string{id})
}

func (a *App) startStationStreams(ids []string) error {
	if a.ctx == nil {
		return fmt.Errorf("station service is not ready")
	}
	selected := make([]stationProvider, 0, len(ids))
	for _, id := range ids {
		for _, provider := range stationProviders {
			if provider.ID == id {
				selected = append(selected, provider)
				break
			}
		}
	}
	if len(selected) == 0 {
		return fmt.Errorf("no valid seismic data providers selected")
	}
	a.stationMu.Lock()
	if a.stationStops == nil {
		a.stationStops = make(map[string]context.CancelFunc)
	}
	if a.stationRuns == nil {
		a.stationRuns = make(map[string]uint64)
	}
	if a.stationProviders == nil {
		a.stationProviders = make(map[string]stationUpdate)
	}
	type launch struct {
		provider stationProvider
		ctx      context.Context
		run      uint64
	}
	launches := make([]launch, 0, len(selected))
	for _, provider := range selected {
		if stop := a.stationStops[provider.ID]; stop != nil {
			stop()
		}
		ctx, cancel := context.WithCancel(a.ctx)
		a.stationRunSequence++
		run := a.stationRunSequence
		a.stationStops[provider.ID] = cancel
		a.stationRuns[provider.ID] = run
		a.stationProviders[provider.ID] = stationUpdate{ProviderID: provider.ID, Provider: provider.Name, State: "connecting", Message: "Opening SeedLink connection…", Stations: []liveStation{}}
		launches = append(launches, launch{provider: provider, ctx: ctx, run: run})
	}
	a.refreshStationSnapshotLocked()
	a.stationMu.Unlock()
	for _, item := range launches {
		go a.runStationStream(item.ctx, item.provider, item.run)
	}
	return nil
}

// StopStationStream closes every active provider socket and ends retries.
func (a *App) StopStationStream() {
	a.stationMu.Lock()
	for id, stop := range a.stationStops {
		stop()
		delete(a.stationStops, id)
		delete(a.stationRuns, id)
	}
	a.stationProviders = make(map[string]stationUpdate)
	a.stationState = stationUpdate{State: "stopped", Message: "All station streams stopped", Stations: []liveStation{}, Providers: []stationProviderUpdate{}}
	a.stationMu.Unlock()
}

func (a *App) runStationStream(ctx context.Context, p stationProvider, run uint64) {
	stations := make(map[string]*liveStation)
	detectors := make(map[string]*stationDetectorState)
	var total uint64
	backoff := time.Second
	for ctx.Err() == nil {
		addr := net.JoinHostPort(p.Host, strconv.Itoa(p.Port))
		conn, err := (&net.Dialer{Timeout: 8 * time.Second, KeepAlive: 25 * time.Second}).DialContext(ctx, "tcp", addr)
		if err == nil {
			a.publishStationState(p, run, "connecting", "Connected · requesting live BHZ waveform", total, stations)
			err = streamSeedLink(ctx, conn, p, stations, detectors, &total, func(p stationProvider, state, message string, packets uint64, stations map[string]*liveStation) {
				a.emitStationUpdate(p, run, state, message, packets, stations)
			})
			conn.Close()
		}
		if ctx.Err() != nil {
			return
		}
		message := "Connection ended; retrying"
		if err != nil {
			message = err.Error()
		}
		a.publishStationState(p, run, "retrying", message, total, stations)
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		if backoff < 30*time.Second {
			backoff *= 2
		}
	}
}

func (a *App) emitStationUpdate(p stationProvider, run uint64, state, message string, packets uint64, stations map[string]*liveStation) {
	a.publishStationState(p, run, state, message, packets, stations)
}

func (a *App) publishStationState(p stationProvider, run uint64, state, message string, packets uint64, stations map[string]*liveStation) {
	update := stationUpdate{ProviderID: p.ID, Provider: p.Name, State: state, Message: message, Packets: packets, Stations: stationSnapshot(stations)}
	a.stationMu.Lock()
	if a.stationRuns[p.ID] != run {
		a.stationMu.Unlock()
		return
	}
	previous := make(map[string]liveStation, len(a.stationProviders[p.ID].Stations))
	for _, s := range a.stationProviders[p.ID].Stations {
		previous[s.ID] = s
	}
	for i := range update.Stations {
		if old, ok := previous[update.Stations[i].ID]; ok && old.Located {
			update.Stations[i].Latitude, update.Stations[i].Longitude, update.Stations[i].Located = old.Latitude, old.Longitude, true
		} else if cached, ok := a.stationLocations.Load(update.Stations[i].ID); ok {
			coords := cached.([3]float64)
			update.Stations[i].Latitude, update.Stations[i].Longitude, update.Stations[i].Located = coords[0], coords[1], coords[2] == 1
		}
	}
	a.stationProviders[p.ID] = update
	a.refreshStationSnapshotLocked()
	a.stationMu.Unlock()
	for _, s := range update.Stations {
		if !s.Located {
			a.queueStationLookup(stationLookup{ID: s.ID, Network: s.Network, Code: s.Code})
		}
	}
}

func (a *App) refreshStationSnapshotLocked() {
	merged := stationUpdate{State: "stopped", Message: "No station streams connected", Stations: []liveStation{}, Providers: []stationProviderUpdate{}}
	stationByID := make(map[string]liveStation)
	streaming, connecting, retrying := 0, 0, 0
	for _, provider := range stationProviders {
		update, exists := a.stationProviders[provider.ID]
		if !exists {
			continue
		}
		merged.Providers = append(merged.Providers, stationProviderUpdate{ID: provider.ID, Name: provider.Name, State: update.State, Message: update.Message, Packets: update.Packets})
		merged.Packets += update.Packets
		switch update.State {
		case "streaming":
			streaming++
		case "connecting":
			connecting++
		case "retrying":
			retrying++
		}
		for _, station := range update.Stations {
			if old, ok := stationByID[station.ID]; !ok || station.LastSeen > old.LastSeen || station.Level > old.Level {
				stationByID[station.ID] = station
			}
		}
	}
	for _, station := range stationByID {
		merged.Stations = append(merged.Stations, station)
	}
	sort.Slice(merged.Stations, func(i, j int) bool { return merged.Stations[i].ID < merged.Stations[j].ID })
	switch {
	case streaming > 0:
		merged.State = "streaming"
		merged.Message = fmt.Sprintf("%d providers streaming · %d retrying", streaming, retrying)
	case connecting > 0:
		merged.State = "connecting"
		merged.Message = fmt.Sprintf("Connecting to %d providers · %d retrying", connecting, retrying)
	case retrying > 0:
		merged.State = "retrying"
		merged.Message = fmt.Sprintf("All %d active providers are retrying", retrying)
	}
	a.stationState = merged
}

func (a *App) queueStationLookup(item stationLookup) {
	if a.stationLookups == nil {
		return
	}
	if _, ok := a.stationLocations.Load(item.ID); ok {
		return
	}
	if _, loaded := a.stationLookupQueued.LoadOrStore(item.ID, true); loaded {
		return
	}
	select {
	case a.stationLookups <- item:
	default:
	}
}

func (a *App) runStationLocationLookups(ctx context.Context) {
	seen := map[string]bool{}
	for {
		select {
		case <-ctx.Done():
			return
		case item := <-a.stationLookups:
			if seen[item.ID] {
				continue
			}
			seen[item.ID] = true
			lat, lon, ok := locateStation(ctx, item.Network, item.Code)
			coords := [3]float64{lat, lon, 0}
			if ok {
				coords[2] = 1
			}
			a.stationLocations.Store(item.ID, coords)
			a.stationMu.Lock()
			for i := range a.stationState.Stations {
				if a.stationState.Stations[i].ID == item.ID {
					a.stationState.Stations[i].Latitude = lat
					a.stationState.Stations[i].Longitude = lon
					a.stationState.Stations[i].Located = ok
					break
				}
			}
			a.stationMu.Unlock()
			select {
			case <-ctx.Done():
				return
			case <-time.After(900 * time.Millisecond):
			}
		}
	}
}

func stationSnapshot(stations map[string]*liveStation) []liveStation {
	out := make([]liveStation, 0, len(stations))
	for _, station := range stations {
		out = append(out, *station)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func streamSeedLink(ctx context.Context, conn net.Conn, p stationProvider, stations map[string]*liveStation, detectors map[string]*stationDetectorState, total *uint64, emit func(stationProvider, string, string, uint64, map[string]*liveStation)) error {
	defer conn.Close()
	done := make(chan struct{})
	defer close(done)
	go func() {
		select {
		case <-ctx.Done():
			_ = conn.Close()
		case <-done:
		}
	}()
	r := bufio.NewReaderSize(conn, 64*1024)
	_ = conn.SetDeadline(time.Now().Add(8 * time.Second))
	if _, err := io.WriteString(conn, "HELLO\r\n"); err != nil {
		return err
	}
	greeting, err := r.ReadString('\n')
	if err != nil {
		return fmt.Errorf("SeedLink greeting failed: %w", err)
	}
	_, _ = r.ReadString('\n') // station/data-centre name
	v4 := strings.Contains(strings.ToUpper(greeting), "SLPROTO:4")
	if v4 {
		if err := seedLinkCommand(conn, r, "SLPROTO 4.0"); err != nil {
			return fmt.Errorf("SeedLink v4 negotiation failed: %w", err)
		}
		_ = conn.SetDeadline(time.Now().Add(8 * time.Second))
		if err := seedLinkCommand(conn, r, "USERAGENT WEQ-DP/8.0.1"); err != nil {
			return err
		}
		if err := seedLinkCommand(conn, r, "STATION *"); err != nil {
			return fmt.Errorf("station subscription rejected: %w", err)
		}
		if err := seedLinkCommand(conn, r, "SELECT *_B_H_Z.2D"); err != nil {
			return fmt.Errorf("BHZ stream selection rejected: %w", err)
		}
		if err := seedLinkCommand(conn, r, "DATA"); err != nil {
			return err
		}
		if err := seedLinkEnd(conn); err != nil {
			return err
		}
		_ = conn.SetDeadline(time.Time{})
		return readSeedLinkV4(ctx, r, p, stations, detectors, total, emit)
	}

	// Legacy servers accept the original single-channel multi-station syntax.
	for _, command := range []string{"STATION *", "SELECT BHZ", "DATA"} {
		if err := seedLinkCommand(conn, r, command); err != nil {
			return fmt.Errorf("%s rejected: %w", command, err)
		}
	}
	if err := seedLinkEnd(conn); err != nil {
		return err
	}
	_ = conn.SetDeadline(time.Time{})
	return readSeedLinkV3(ctx, r, p, stations, detectors, total, emit)
}

func seedLinkCommand(conn net.Conn, r *bufio.Reader, command string) error {
	if _, err := fmt.Fprintf(conn, "%s\r\n", command); err != nil {
		return err
	}
	line, err := r.ReadString('\n')
	if err != nil {
		return err
	}
	line = strings.TrimSpace(line)
	if strings.HasPrefix(strings.ToUpper(line), "ERROR") {
		return fmt.Errorf("%s", line)
	}
	if strings.EqualFold(line, "OK") || strings.HasPrefix(strings.ToUpper(line), "OK ") {
		return nil
	}
	return fmt.Errorf("unexpected response: %s", line)
}

func seedLinkEnd(conn net.Conn) error {
	_, err := io.WriteString(conn, "END\r\n")
	return err
}

func readSeedLinkV4(ctx context.Context, r *bufio.Reader, p stationProvider, stations map[string]*liveStation, detectors map[string]*stationDetectorState, total *uint64, emit func(stationProvider, string, string, uint64, map[string]*liveStation)) error {
	lastEmit := time.Now()
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		header := make([]byte, 17)
		if _, err := io.ReadFull(r, header); err != nil {
			return err
		}
		if string(header[:2]) != "SE" {
			return fmt.Errorf("invalid SeedLink v4 packet")
		}
		length := binary.LittleEndian.Uint32(header[4:8])
		stationLen := int(header[16])
		if length > 8*1024*1024 || stationLen == 0 || stationLen > 128 {
			return fmt.Errorf("invalid SeedLink packet size")
		}
		rest := make([]byte, stationLen+int(length))
		if _, err := io.ReadFull(r, rest); err != nil {
			return err
		}
		if header[2] == '2' && header[3] == 'D' {
			id := string(rest[:stationLen])
			payload := rest[stationLen:]
			network, code, channel := parseMiniSeed2ID(payload)
			if network == "" {
				network, code = splitSeedLinkID(id)
			}
			if network != "" && code != "" {
				recordStation(stations, detectors, p, network, code, channel, payload, time.Now())
				*total++
			}
		}
		if time.Since(lastEmit) > time.Second {
			emit(p, "streaming", "Receiving live station packets", *total, stations)
			lastEmit = time.Now()
		}
	}
}

func readSeedLinkV3(ctx context.Context, r *bufio.Reader, p stationProvider, stations map[string]*liveStation, detectors map[string]*stationDetectorState, total *uint64, emit func(stationProvider, string, string, uint64, map[string]*liveStation)) error {
	lastEmit := time.Now()
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		record, err := readMiniSeed2Record(r)
		if err != nil {
			return err
		}
		network, code, channel := parseMiniSeed2ID(record)
		if network != "" && code != "" {
			recordStation(stations, detectors, p, network, code, channel, record, time.Now())
			*total++
		}
		if time.Since(lastEmit) > time.Second {
			emit(p, "streaming", "Receiving live station packets", *total, stations)
			lastEmit = time.Now()
		}
	}
}

func readMiniSeed2Record(r *bufio.Reader) ([]byte, error) {
	header := make([]byte, 48)
	if _, err := io.ReadFull(r, header); err != nil {
		return nil, err
	}
	if !isMiniSeed2Header(header) {
		return nil, fmt.Errorf("invalid MiniSEED v2 record")
	}
	prefix := header
	blockette := int(binary.BigEndian.Uint16(header[46:48]))
	for blockette > 0 && blockette < 4096 {
		need := blockette + 8
		for len(prefix) < need {
			chunk := make([]byte, need-len(prefix))
			if _, err := io.ReadFull(r, chunk); err != nil {
				return nil, err
			}
			prefix = append(prefix, chunk...)
		}
		if binary.BigEndian.Uint16(prefix[blockette:blockette+2]) == 1000 {
			exponent := prefix[blockette+6]
			if exponent < 7 || exponent > 20 {
				return nil, fmt.Errorf("unsupported MiniSEED record length")
			}
			recordLen := 1 << exponent
			if recordLen < len(prefix) {
				return nil, fmt.Errorf("invalid MiniSEED record length")
			}
			record := make([]byte, recordLen)
			copy(record, prefix)
			if _, err := io.ReadFull(r, record[len(prefix):]); err != nil {
				return nil, err
			}
			return record, nil
		}
		next := int(binary.BigEndian.Uint16(prefix[blockette+2 : blockette+4]))
		if next == blockette {
			break
		}
		blockette = next
	}
	return nil, fmt.Errorf("MiniSEED record has no length blockette")
}

func isMiniSeed2Header(b []byte) bool {
	if len(b) < 48 {
		return false
	}
	for _, c := range b[:6] {
		if c < '0' || c > '9' {
			return false
		}
	}
	return b[6] == 'D' || b[6] == 'R' || b[6] == 'Q' || b[6] == 'M'
}

func parseMiniSeed2ID(record []byte) (string, string, string) {
	if !isMiniSeed2Header(record) {
		return "", "", ""
	}
	station := strings.TrimSpace(string(record[8:13]))
	channel := strings.TrimSpace(string(record[15:18]))
	network := strings.TrimSpace(string(record[18:20]))
	if len(network) > 8 || len(station) > 8 {
		return "", "", ""
	}
	return network, station, channel
}

func splitSeedLinkID(id string) (string, string) {
	parts := strings.SplitN(id, "_", 2)
	if len(parts) != 2 {
		return "", ""
	}
	return strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1])
}

func recordStation(stations map[string]*liveStation, detectors map[string]*stationDetectorState, p stationProvider, network, code, channel string, record []byte, seen time.Time) {
	id := network + "_" + code
	item := stations[id]
	if item == nil {
		if len(stations) >= 300 {
			return
		}
		item = &liveStation{ID: id, Network: network, Code: code, Provider: p.Name}
		stations[id] = item
	}
	item.Channel = channel
	item.Packets++
	item.LastSeen = seen.UTC().Format(time.RFC3339)
	state := detectors[id]
	if state == nil {
		state = &stationDetectorState{}
		detectors[id] = state
	}
	item.Level = state.observe(record, seen)
}

// locateStation queries public FDSN station metadata for a station ID. Results
// are cached by the caller in later UI updates; this first pass deliberately
// uses the standards-based text endpoint and never guesses station coordinates.
func locateStation(ctx context.Context, network, station string) (float64, float64, bool) {
	for _, s := range []string{network, station} {
		if s == "" {
			return 0, 0, false
		}
		for _, r := range s {
			if !(r >= 'A' && r <= 'Z' || r >= '0' && r <= '9') {
				return 0, 0, false
			}
		}
	}
	u, _ := url.Parse("https://service.iris.edu/fdsnws/station/1/query")
	q := u.Query()
	q.Set("net", network)
	q.Set("sta", station)
	q.Set("level", "station")
	q.Set("format", "text")
	q.Set("nodata", "404")
	u.RawQuery = q.Encode()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	client := &http.Client{Timeout: 7 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return 0, 0, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0, 0, false
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 128*1024))
	if err != nil {
		return 0, 0, false
	}
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Split(line, "|")
		if len(fields) < 4 {
			fields = strings.Fields(line)
		}
		if len(fields) >= 4 {
			lat, e1 := strconv.ParseFloat(strings.TrimSpace(fields[2]), 64)
			lon, e2 := strconv.ParseFloat(strings.TrimSpace(fields[3]), 64)
			if e1 == nil && e2 == nil && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180 {
				return lat, lon, true
			}
		}
	}
	return 0, 0, false
}
