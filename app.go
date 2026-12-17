package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/subtle"
	"embed"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"html"
	"image"
	"image/color"
	"image/draw"
	_ "image/jpeg"
	"image/png"
	"io"
	"log"
	"net"
	"net/http"
	neturl "net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	wailsruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

// Bundled WAV defaults remain available even when an installation's audio
// directory is missing. Existing user WAVs beside the executable take priority.
//
//go:embed audio/*.wav
var bundledAlertAudio embed.FS

type App struct {
	ctx                 context.Context
	stationMu           sync.Mutex
	stationStops        map[string]context.CancelFunc
	stationRuns         map[string]uint64
	stationRunSequence  uint64
	stationProviders    map[string]stationUpdate
	stationState        stationUpdate
	stationLookups      chan stationLookup
	stationLookupQueued sync.Map
	stationLocations    sync.Map
	googleMu            sync.RWMutex
	googleKey           string
	googleVoices        map[string]string
	elevenMu            sync.RWMutex
	elevenKey           string
	elevenVoices        map[string]string
	azureMu             sync.RWMutex
	azureKey            string
	azureRegion         string
	azureVoices         map[string]string
	cwaMu               sync.RWMutex
	cwaKey              string
	iigeaMu             sync.RWMutex
	iigeaServer         *http.Server
	iigeaToken          string
	iigeaSeq            uint64
	iigeaLatest         map[string]interface{}
	iigeaTunnel         *exec.Cmd
}

var allowedFeeds = map[string]bool{
	"geonet://earthquake": true,
	"shakealert://eew":    true,
	"cwa://earthquake":    true,
	"emsc://earthquake":   true,
	"gfz://earthquake":    true,
	"ingv://earthquake":   true,
	"ssn://earthquake":    true,
	"bmkg://earthquake":   true,
	"https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_week.geojson":                        true,
	"https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_month.geojson":                       true,
	"https://www.seismicportal.eu/fdsnws/event/1/query?format=text&minmag=2.5&limit=50":                 true,
	"https://geofon.gfz-potsdam.de/fdsnws/event/1/query?format=text&minmag=2.5&limit=50&end=2100-01-01": true,
	"http://early-est.rm.ingv.it/monitor.xml":                                                           true,
	"https://data.bmkg.go.id/DataMKG/TEWS/gempadirasakan.json":                                          true,
	"https://mapserveride.ineter.gob.ni/geoserver/wsINETER-DGGG/ows?service=WFS&version=1.1.0&request=GetFeature&typeName=wsINETER-DGGG:EventosSismicos10D&outputFormat=application/json": true,
	"https://api.wolfx.jp/cenc_eqlist.json":         true,
	"https://api.wolfx.jp/cenc_eew.json":            true,
	"https://api.wolfx.jp/cwa_eew.json":             true,
	"mangxu://earthquake":                           true,
	"http://www.ssn.unam.mx/rss/ultimos-sismos.xml": true,
	"https://data.weather.gov.hk/weatherAPI/opendata/earthquake.php?dataType=qem&lang=en":                                true,
	"https://webservices.ingv.it/fdsnws/event/1/query?format=text&minmag=2.5&limit=50&orderby=time&starttime=2026-01-01": true,
	"https://www.tsunami.gov/events/xml/PAAQCAP.xml":                                                                     true,
	"https://www.tsunami.gov/events/xml/PHEBCAP.xml":                                                                     true,
}

// FetchTsunamiEventData retrieves only the event-data JSON resource linked by
// an official tsunami.gov CAP bulletin. The constrained path prevents the CAP
// resource bridge from becoming an arbitrary URL fetcher.
func (a *App) FetchTsunamiEventData(rawURL string) (string, error) {
	parsed, err := neturl.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return "", fmt.Errorf("invalid tsunami event-data URL")
	}
	host := strings.ToLower(parsed.Hostname())
	if (parsed.Scheme != "http" && parsed.Scheme != "https") || (host != "www.tsunami.gov" && host != "tsunami.gov") || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", fmt.Errorf("tsunami event-data URL is not allowlisted")
	}
	if !regexp.MustCompile(`^/events/(PAAQ|PHEB)/[0-9]{4}/[0-9]{2}/[0-9]{2}/[A-Za-z0-9_-]+/[0-9]+/[A-Z0-9]+/(PAAQ|PHEB)\.json$`).MatchString(parsed.Path) {
		return "", fmt.Errorf("unsupported tsunami event-data path")
	}
	parsed.Scheme = "https"
	parsed.Host = "www.tsunami.gov"
	return a.fetchTsunamiURL(parsed.String(), 4<<20)
}

// FetchNWSForecastZone retrieves an official NWS zone polygon referenced by a
// tsunami CAP UGC. Foreign zones without an NWS geometry are omitted by the UI.
func (a *App) FetchNWSForecastZone(code string) (string, error) {
	code = strings.ToUpper(strings.TrimSpace(code))
	if !regexp.MustCompile(`^[A-Z]{2}[CZ][0-9]{3}$`).MatchString(code) {
		return "", fmt.Errorf("invalid NWS zone code")
	}
	for _, zoneType := range []string{"forecast", "marine"} {
		body, err := a.fetchTsunamiURL("https://api.weather.gov/zones/"+zoneType+"/"+code, 12<<20)
		if err == nil {
			return body, nil
		}
	}
	return "", fmt.Errorf("NWS zone %s geometry unavailable", code)
}

// FetchActiveNWSTsunamiAlerts retrieves active tsunami alert polygons from the
// official NWS API. CAP bulletins remain the source for the bulletin and TTS;
// this GeoJSON endpoint supplies the active warning footprint for the map.
func (a *App) FetchActiveNWSTsunamiAlerts() (string, error) {
	query := neturl.Values{}
	query.Add("status", "actual")
	query.Add("event", "Tsunami Warning")
	query.Add("event", "Tsunami Advisory")
	query.Add("event", "Tsunami Watch")
	return a.fetchTsunamiURL("https://api.weather.gov/alerts/active?"+query.Encode(), 12<<20)
}

func (a *App) fetchTsunamiURL(rawURL string, maxBytes int64) (string, error) {
	client := &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) > 3 || req.URL.Scheme != "https" {
			return fmt.Errorf("unsafe tsunami data redirect")
		}
		host := strings.ToLower(req.URL.Hostname())
		if host != "www.tsunami.gov" && host != "tsunami.gov" && host != "api.weather.gov" {
			return fmt.Errorf("tsunami data redirected outside NOAA services")
		}
		return nil
	}}
	req, err := http.NewRequestWithContext(a.ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "WEQ-DP-Realtime-Earthquake/8.0.20 (tsunami bulletin client)")
	req.Header.Set("Accept", "application/geo+json, application/json, application/xml, text/xml")
	res, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return "", fmt.Errorf("NOAA service returned %s", res.Status)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, maxBytes+1))
	if err != nil {
		return "", err
	}
	if int64(len(body)) > maxBytes {
		return "", fmt.Errorf("NOAA response exceeded size limit")
	}
	return string(body), nil
}

func (a *App) FetchMapIndex() (string, error) {
	return a.fetchMapURL("https://www.geoboundaries.org/api/current/gbOpen/ALL/ADM0/")
}

func (a *App) FetchAdminIndex(iso, level string) (string, error) {
	iso = strings.ToUpper(strings.TrimSpace(iso))
	if len(iso) != 3 || (level != "ADM1" && level != "ADM2" && level != "ADM3") {
		return "", fmt.Errorf("invalid administrative boundary request")
	}
	for _, r := range iso {
		if r < 'A' || r > 'Z' {
			return "", fmt.Errorf("invalid country code")
		}
	}
	return a.fetchMapURL("https://www.geoboundaries.org/api/current/gbOpen/" + iso + "/" + level + "/")
}

func (a *App) FetchUSGSResource(rawURL string) (string, error) {
	parsed, err := neturl.Parse(rawURL)
	if err != nil {
		return "", err
	}
	host := strings.ToLower(parsed.Hostname())
	if parsed.Scheme != "https" || (host != "usgs.gov" && !strings.HasSuffix(host, ".usgs.gov")) {
		return "", fmt.Errorf("USGS URL is not allowlisted")
	}
	client := &http.Client{Timeout: 20 * time.Second}
	req, err := http.NewRequestWithContext(a.ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "WEQ-DP-Realtime-Earthquake/1.2")
	res, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return "", fmt.Errorf("USGS returned %s", res.Status)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, 12<<20))
	if err != nil {
		return "", err
	}
	return string(body), nil
}

// FetchBMKGShakeMap returns BMKG's actual MMI map, cropped to its plotted
// geographic frame with the uniform sea background made transparent. BMKG's
// open feed publishes the map as a JPEG rather than a georeferenced grid.
func (a *App) FetchBMKGShakeMap(filename string) (string, error) {
	filename = strings.TrimSpace(filename)
	if !regexp.MustCompile(`^\d{14}\.mmi\.jpg$`).MatchString(filename) {
		return "", fmt.Errorf("invalid BMKG ShakeMap filename")
	}
	client := &http.Client{Timeout: 20 * time.Second}
	req, err := http.NewRequestWithContext(a.ctx, http.MethodGet, "https://static.bmkg.go.id/"+filename, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "WEQ-DP-Realtime-Earthquake/1.0")
	res, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return "", fmt.Errorf("BMKG ShakeMap returned %s", res.Status)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, 12<<20))
	if err != nil {
		return "", err
	}
	decoded, _, err := image.Decode(bytes.NewReader(body))
	if err != nil {
		return "", fmt.Errorf("decode BMKG ShakeMap: %w", err)
	}
	plot := detectBMKGPlotFrame(decoded)
	if plot.Dx() < 64 || plot.Dy() < 64 {
		return "", fmt.Errorf("BMKG ShakeMap plot frame is too small")
	}
	result := image.NewRGBA(image.Rect(0, 0, plot.Dx(), plot.Dy()))
	draw.Draw(result, result.Bounds(), decoded, plot.Min, draw.Src)
	makeSeaTransparent(result)
	makeBMKGIntensityOnly(result)
	var encoded bytes.Buffer
	if err := (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&encoded, result); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(encoded.Bytes()), nil
}

func detectBMKGPlotFrame(img image.Image) image.Rectangle {
	bounds := img.Bounds()
	w, h := bounds.Dx(), bounds.Dy()
	if w < 128 || h < 128 {
		return image.Rectangle{}
	}
	// The chart's plot is the broad blue sea field. Detect it by color instead
	// of black border lines: border/tick weight varies by JPEG and can make a
	// legend divider look like the plot's bottom edge.
	seaBlue := func(x, y int) bool {
		r, g, b, _ := img.At(x, y).RGBA()
		return b > g+0x1400 && g > r+0x0f00 && b > 0x5000
	}
	rowCounts := make([]int, h)
	colCounts := make([]int, w)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			if seaBlue(bounds.Min.X+x, bounds.Min.Y+y) {
				rowCounts[y]++
				colCounts[x]++
			}
		}
	}
	rowFirst, rowLast, rowBest := longestBMKGRun(rowCounts, w*35/100)
	colFirst, colLast, colBest := longestBMKGRun(colCounts, h*25/100)
	if rowBest < w*50/100 || colBest < h*45/100 {
		return image.Rectangle{}
	}
	plot := image.Rect(bounds.Min.X+colFirst, bounds.Min.Y+rowFirst, bounds.Min.X+colLast+1, bounds.Min.Y+rowLast+1)
	if plot.Dx() < 64 || plot.Dy() < 64 {
		return image.Rectangle{}
	}
	aspect := float64(plot.Dy()) / float64(plot.Dx())
	if aspect < .94 || aspect > 1.06 {
		return image.Rectangle{}
	}
	return plot
}

func longestBMKGRun(counts []int, threshold int) (first, last, length int) {
	bestFirst, bestLast, bestLength := -1, -1, 0
	runFirst := -1
	for i, count := range counts {
		if count >= threshold {
			if runFirst < 0 {
				runFirst = i
			}
			continue
		}
		if runFirst >= 0 && i-runFirst > bestLength {
			bestFirst, bestLast, bestLength = runFirst, i-1, i-runFirst
		}
		runFirst = -1
	}
	if runFirst >= 0 && len(counts)-runFirst > bestLength {
		bestFirst, bestLast, bestLength = runFirst, len(counts)-1, len(counts)-runFirst
	}
	if bestFirst < 0 {
		return 0, 0, 0
	}
	return bestFirst, bestLast, bestLength
}

func makeSeaTransparent(img *image.RGBA) {
	w, h := img.Bounds().Dx(), img.Bounds().Dy()
	if w < 3 || h < 3 {
		return
	}
	sea := img.RGBAAt(w/2, h/20)
	queue := make([]int, 0, w*4)
	queued := make([]bool, w*h)
	for x := 0; x < w; x++ {
		queue = append(queue, x, (h-1)*w+x)
		queued[x], queued[(h-1)*w+x] = true, true
	}
	for y := 1; y < h-1; y++ {
		left, right := y*w, y*w+w-1
		queue = append(queue, left, right)
		queued[left], queued[right] = true, true
	}
	closeToSea := func(c color.RGBA) bool {
		dr, dg, db := int(c.R)-int(sea.R), int(c.G)-int(sea.G), int(c.B)-int(sea.B)
		return dr*dr+dg*dg+db*db <= 24*24
	}
	for head := 0; head < len(queue); head++ {
		index := queue[head]
		x, y := index%w, index/w
		c := img.RGBAAt(x, y)
		if !closeToSea(c) || c.A == 0 {
			continue
		}
		img.SetRGBA(x, y, color.RGBA{})
		neighbors := [4]int{index - 1, index + 1, index - w, index + w}
		for _, next := range neighbors {
			if next < 0 || next >= w*h || queued[next] {
				continue
			}
			if (next/w == y && (next%w == 0 || next%w == w-1)) || (next%w == x && (next/w == 0 || next/w == h-1)) {
				continue
			}
			queued[next] = true
			queue = append(queue, next)
		}
	}
}

// makeBMKGIntensityOnly removes map annotations from BMKG's chart image so
// only its colored felt-intensity field is draped over the app's basemap.
// Broad red intensity patches are retained; thin red tectonic lines are not.
func makeBMKGIntensityOnly(img *image.RGBA) {
	bounds := img.Bounds()
	w, h := bounds.Dx(), bounds.Dy()
	if w < 3 || h < 3 {
		return
	}
	colored := make([]bool, w*h)
	red := make([]bool, w*h)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := img.RGBAAt(x, y)
			if c.A == 0 {
				continue
			}
			r, g, b := int(c.R), int(c.G), int(c.B)
			maxc := maxInt(r, maxInt(g, b))
			minc := minInt(r, minInt(g, b))
			// Remove gray/black text, contours, and low-contrast map details.
			if maxc < 72 || (maxc-minc)*100/maxc < 24 {
				img.SetRGBA(x, y, color.RGBA{})
				continue
			}
			i := y*w + x
			colored[i] = true
			red[i] = r > 130 && g*100 < r*68 && b*100 < r*72
		}
	}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			i := y*w + x
			if !colored[i] || !red[i] {
				continue
			}
			neighbors := 0
			for dy := -2; dy <= 2; dy++ {
				for dx := -2; dx <= 2; dx++ {
					nx, ny := x+dx, y+dy
					if nx >= 0 && nx < w && ny >= 0 && ny < h && red[ny*w+nx] {
						neighbors++
					}
				}
			}
			if neighbors < 12 {
				img.SetRGBA(x, y, color.RGBA{})
			}
		}
	}
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func (a *App) FetchMapFile(rawURL string) (string, error) {
	parsed, err := neturl.Parse(rawURL)
	if err != nil {
		return "", err
	}
	allowedHosts := map[string]bool{"github.com": true, "raw.githubusercontent.com": true, "media.githubusercontent.com": true, "geoboundaries.org": true, "www.geoboundaries.org": true}
	if parsed.Scheme != "https" || !allowedHosts[strings.ToLower(parsed.Hostname())] {
		return "", fmt.Errorf("map URL is not allowlisted")
	}
	return a.fetchMapURL(rawURL)
}

func (a *App) fetchMapURL(rawURL string) (string, error) {
	client := &http.Client{Timeout: 25 * time.Second}
	req, err := http.NewRequestWithContext(a.ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "WEQ-DP-Realtime-Earthquake/1.1")
	res, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return "", fmt.Errorf("map service returned %s", res.Status)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, 100<<20))
	if err != nil {
		return "", err
	}
	return string(body), nil
}

func NewApp() *App { return &App{} }
func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
	a.stationLookups = make(chan stationLookup, 200)
	go a.runStationLocationLookups(ctx)
}

// ConfigureIIGEAWebhook starts a loopback-only receiver. A public HTTPS tunnel
// may forward to this address without exposing a listener on the local network.
func (a *App) ConfigureIIGEAWebhook(port int, token string) (string, error) {
	if port < 1024 || port > 65535 {
		return "", fmt.Errorf("port must be between 1024 and 65535")
	}
	token = strings.TrimSpace(token)
	if len(token) < 24 || len(token) > 256 {
		return "", fmt.Errorf("webhook token must be at least 24 characters")
	}
	a.iigeaMu.Lock()
	previous := a.iigeaServer
	a.iigeaServer = nil
	a.iigeaToken = token
	a.iigeaMu.Unlock()
	if previous != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		_ = previous.Shutdown(ctx)
		cancel()
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/iigea/health", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"ok":true,"service":"WEQ-DP IIGEA receiver"}`)
	})
	mux.HandleFunc("/iigea/webhook", a.receiveIIGEAWebhook)
	server := &http.Server{
		Addr:              fmt.Sprintf("127.0.0.1:%d", port),
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       8 * time.Second,
		WriteTimeout:      8 * time.Second,
		IdleTimeout:       30 * time.Second,
	}
	listener, err := net.Listen("tcp", server.Addr)
	if err != nil {
		return "", fmt.Errorf("start IIGEA receiver: %w", err)
	}
	a.iigeaMu.Lock()
	a.iigeaServer = server
	a.iigeaMu.Unlock()
	go func() { _ = server.Serve(listener) }()
	return fmt.Sprintf("http://127.0.0.1:%d/iigea/webhook", port), nil
}

func (a *App) receiveIIGEAWebhook(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "POST, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-WEQ-Token, Authorization")
	w.Header().Set("Access-Control-Allow-Private-Network", "true")
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	a.iigeaMu.RLock()
	token := a.iigeaToken
	a.iigeaMu.RUnlock()
	provided := strings.TrimSpace(r.Header.Get("X-WEQ-Token"))
	if provided == "" {
		provided = strings.TrimPrefix(strings.TrimSpace(r.Header.Get("Authorization")), "Bearer ")
	}
	if token == "" || subtle.ConstantTimeCompare([]byte(provided), []byte(token)) != 1 {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	defer r.Body.Close()
	decoder := json.NewDecoder(io.LimitReader(r.Body, 64<<10))
	decoder.UseNumber()
	payload := map[string]interface{}{}
	if err := decoder.Decode(&payload); err != nil {
		http.Error(w, "invalid JSON", http.StatusBadRequest)
		return
	}
	if len(payload) == 0 {
		http.Error(w, "empty payload", http.StatusBadRequest)
		return
	}
	payload["source"] = "IIGEA"
	payload["receivedAt"] = time.Now().UTC().Format(time.RFC3339Nano)
	a.iigeaMu.Lock()
	a.iigeaSeq++
	payload["sequence"] = a.iigeaSeq
	a.iigeaLatest = payload
	a.iigeaMu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusAccepted)
	_, _ = io.WriteString(w, `{"accepted":true}`)
}

func (a *App) GetLatestIIGEAWebhook(after uint64) (string, error) {
	a.iigeaMu.RLock()
	defer a.iigeaMu.RUnlock()
	if a.iigeaLatest == nil || a.iigeaSeq <= after {
		return "", nil
	}
	body, err := json.Marshal(a.iigeaLatest)
	if err != nil {
		return "", err
	}
	return string(body), nil
}

func (a *App) StopIIGEAWebhook() error {
	_ = a.StopIIGEAPublicTunnel()
	a.iigeaMu.Lock()
	server := a.iigeaServer
	a.iigeaServer = nil
	a.iigeaMu.Unlock()
	if server == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	return server.Shutdown(ctx)
}

func (a *App) StartIIGEAPublicTunnel() (string, error) {
	a.iigeaMu.RLock()
	server := a.iigeaServer
	localAddress := ""
	if server != nil {
		localAddress = server.Addr
	}
	a.iigeaMu.RUnlock()
	if server == nil {
		return "", fmt.Errorf("start the local IIGEA receiver first")
	}
	_ = a.StopIIGEAPublicTunnel()
	configDir, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("locate application data: %w", err)
	}
	toolDir := filepath.Join(configDir, "WEQ-DP", "tools")
	if err := os.MkdirAll(toolDir, 0700); err != nil {
		return "", fmt.Errorf("create tools directory: %w", err)
	}
	cloudflared := filepath.Join(toolDir, "cloudflared.exe")
	if info, statErr := os.Stat(cloudflared); statErr != nil || info.Size() < 1<<20 {
		if err := downloadCloudflared(cloudflared); err != nil {
			return "", err
		}
	}
	cmd := exec.Command(cloudflared, "tunnel", "--no-autoupdate", "--url", "http://"+localAddress)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return "", err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return "", err
	}
	if err := cmd.Start(); err != nil {
		return "", fmt.Errorf("start public tunnel: %w", err)
	}
	a.iigeaMu.Lock()
	a.iigeaTunnel = cmd
	a.iigeaMu.Unlock()
	lines := make(chan string, 32)
	scan := func(reader io.Reader) {
		scanner := bufio.NewScanner(reader)
		for scanner.Scan() {
			select {
			case lines <- scanner.Text():
			default:
			}
		}
	}
	go scan(stdout)
	go scan(stderr)
	urlPattern := regexp.MustCompile(`https://[a-z0-9-]+\.trycloudflare\.com`)
	timer := time.NewTimer(30 * time.Second)
	defer timer.Stop()
	for {
		select {
		case line := <-lines:
			if publicURL := urlPattern.FindString(strings.ToLower(line)); publicURL != "" {
				go func() { _ = cmd.Wait() }()
				return publicURL + "/iigea/webhook", nil
			}
		case <-timer.C:
			_ = a.StopIIGEAPublicTunnel()
			return "", fmt.Errorf("public tunnel did not return an HTTPS URL")
		}
	}
}

func downloadCloudflared(destination string) error {
	client := &http.Client{Timeout: 2 * time.Minute}
	request, err := http.NewRequest(http.MethodGet, "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe", nil)
	if err != nil {
		return err
	}
	request.Header.Set("User-Agent", "WEQ-DP-Realtime-Earthquake/6.4")
	response, err := client.Do(request)
	if err != nil {
		return fmt.Errorf("download public tunnel helper: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return fmt.Errorf("download public tunnel helper: %s", response.Status)
	}
	temporary := destination + ".download"
	file, err := os.OpenFile(temporary, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0700)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(file, io.LimitReader(response.Body, 150<<20))
	closeErr := file.Close()
	if copyErr != nil {
		_ = os.Remove(temporary)
		return copyErr
	}
	if closeErr != nil {
		_ = os.Remove(temporary)
		return closeErr
	}
	if err := os.Rename(temporary, destination); err != nil {
		_ = os.Remove(temporary)
		return err
	}
	return nil
}

func (a *App) StopIIGEAPublicTunnel() error {
	a.iigeaMu.Lock()
	cmd := a.iigeaTunnel
	a.iigeaTunnel = nil
	a.iigeaMu.Unlock()
	if cmd == nil || cmd.Process == nil {
		return nil
	}
	if err := cmd.Process.Kill(); err != nil && !strings.Contains(strings.ToLower(err.Error()), "finished") {
		return fmt.Errorf("stop public tunnel: %w", err)
	}
	return nil
}

func (a *App) PlayMagnitudeAudio(band string) (string, error) {
	return playAlertAudio(band)
}

func playAlertAudio(band string) (string, error) {
	files := map[string]string{
		"low":             "magnitude-2.5-4.9.wav",
		"medium":          "magnitude-5.0-6.9.wav",
		"high":            "magnitude-7.0-9.9.wav",
		"cencLow":         "cenc-eew-intensity-1-6.wav",
		"cencHigh":        "cenc-eew-intensity-7-12.wav",
		"cwaForecast":     "cwa-eew-forecast-1-4.wav",
		"cwaWarning":      "cwa-eew-warning-5-7.wav",
		"eewForecast":     "eew-general.wav",
		"eewWarning":      "cenc-eew-intensity-7-12.wav",
		"simForecast":     "cwa-eew-forecast-1-4.wav",
		"simWarning":      "cwa-eew-warning-5-7.wav",
		"tsunamiWarning":  "tsunami-warning.wav",
		"tsunamiAdvisory": "tsunami-advisory.wav",
		"tsunamiOther":    "tsunami-other.wav",
		"mangxuEEW":       "eew-general.wav",
		"chinaEEW":        "eew-general.wav",
		"shakealertEEW":   "eew-general.wav",
	}
	name, ok := files[band]
	if !ok {
		return "", fmt.Errorf("invalid alert audio band")
	}
	executable, err := os.Executable()
	if err != nil {
		return "", fmt.Errorf("locate application: %w", err)
	}
	path := filepath.Join(filepath.Dir(executable), "audio", name)
	if customPath, customErr := userAlertSoundPath(band); customErr == nil {
		if info, statErr := os.Stat(customPath); statErr == nil && !info.IsDir() && info.Size() > 0 && info.Size() <= 20<<20 {
			path = customPath
		}
	}
	playPath, cleanup, err := resolveAlertAudioPath(path, name)
	if err != nil {
		return "", err
	}
	defer cleanup()
	info, err := os.Stat(playPath)
	if err != nil {
		return "", fmt.Errorf("alert audio is unavailable: %w", err)
	}
	if info.IsDir() || info.Size() <= 0 || info.Size() > 20<<20 {
		return "", fmt.Errorf("custom alert audio must be a WAV file under 20 MB")
	}
	wavPath, err := syscall.UTF16PtrFromString(playPath)
	if err != nil {
		return "", fmt.Errorf("encode alert WAV path: %w", err)
	}
	playSound := syscall.NewLazyDLL("winmm.dll").NewProc("PlaySoundW")
	// SND_FILENAME | SND_NODEFAULT; synchronous playback keeps an alert WAV
	// from being cut off when the TTS announcement starts immediately after it.
	result, _, playErr := playSound.Call(uintptr(unsafe.Pointer(wavPath)), 0, 0x00020002)
	if result == 0 {
		if playErr != syscall.Errno(0) {
			return "", fmt.Errorf("play alert WAV: %w", playErr)
		}
		return "", fmt.Errorf("play alert WAV: Windows could not play the selected file")
	}
	return "custom WAV", nil
}

func (a *App) PlayTsunamiAlert(level string) (string, error) {
	band := "tsunamiOther"
	if level == "warning" {
		band = "tsunamiWarning"
	} else if level == "advisory" {
		band = "tsunamiAdvisory"
	}
	return a.PlayMagnitudeAudio(band)
}

func (a *App) SetCustomAlertSound(key, encoded string) error {
	path, err := userAlertSoundPath(key)
	if err != nil {
		return err
	}
	if len(encoded) > 28<<20 {
		return fmt.Errorf("WAV file exceeds 20 MB")
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return fmt.Errorf("invalid WAV encoding")
	}
	if len(data) < 44 || len(data) > 20<<20 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WAVE" {
		return fmt.Errorf("select a valid WAV file under 20 MB")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	return os.WriteFile(path, data, 0600)
}

// SelectCustomAlertSound keeps WAV data on the native side of the WebView
// bridge. Large base64 messages can exhaust the renderer's memory.
func (a *App) SelectCustomAlertSound(key string) (name string, err error) {
	log.Printf("sound picker: requested category=%s", key)
	defer func() {
		if err != nil {
			log.Printf("sound picker: failed category=%s error=%v", key, err)
		} else if name != "" {
			log.Printf("sound picker: saved category=%s", key)
		} else {
			log.Printf("sound picker: cancelled category=%s", key)
		}
	}()
	path, err := userAlertSoundPath(key)
	if err != nil {
		return "", err
	}
	if a.ctx == nil {
		return "", fmt.Errorf("application window is not ready")
	}
	selected, err := wailsruntime.OpenFileDialog(a.ctx, wailsruntime.OpenDialogOptions{
		Title:   "Choose alert WAV",
		Filters: []wailsruntime.FileFilter{{DisplayName: "WAV audio (*.wav)", Pattern: "*.wav"}},
	})
	log.Printf("sound picker: dialog returned category=%s selected=%t", key, selected != "")
	if err != nil || selected == "" {
		return "", err
	}
	file, err := os.Open(selected)
	if err != nil {
		return "", fmt.Errorf("open WAV: %w", err)
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, (20<<20)+1))
	log.Printf("sound picker: read category=%s bytes=%d", key, len(data))
	if err != nil {
		return "", fmt.Errorf("read WAV: %w", err)
	}
	if len(data) < 44 || len(data) > 20<<20 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WAVE" {
		return "", fmt.Errorf("select a valid WAV file under 20 MB")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return "", err
	}
	if err := os.WriteFile(path, data, 0600); err != nil {
		return "", err
	}
	return filepath.Base(selected), nil
}

func (a *App) ResetCustomAlertSound(key string) error {
	path, err := userAlertSoundPath(key)
	if err != nil {
		return err
	}
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

func (a *App) HasCustomAlertSound(key string) bool {
	path, err := userAlertSoundPath(key)
	if err != nil {
		return false
	}
	info, err := os.Stat(path)
	return err == nil && !info.IsDir() && info.Size() > 0 && info.Size() <= 20<<20
}

func userAlertSoundPath(key string) (string, error) {
	if _, ok := configurableAlertSounds[key]; !ok {
		return "", fmt.Errorf("unknown alert sound category")
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "WEQ-DP", "audio", "custom-"+key+".wav"), nil
}

var configurableAlertSounds = map[string]bool{
	"low": true, "medium": true, "high": true, "cencLow": true, "cencHigh": true, "cwaForecast": true, "cwaWarning": true,
	"eewForecast": true, "eewWarning": true,
	"simForecast": true, "simWarning": true,
	"tsunamiWarning": true, "tsunamiAdvisory": true, "tsunamiOther": true, "mangxuEEW": true, "chinaEEW": true, "shakealertEEW": true,
}

func resolveAlertAudioPath(path, name string) (string, func(), error) {
	noCleanup := func() {}
	if info, err := os.Stat(path); err == nil {
		if info.IsDir() || info.Size() <= 0 || info.Size() > 20<<20 {
			return "", noCleanup, fmt.Errorf("custom alert audio must be a WAV file under 20 MB")
		}
		return path, noCleanup, nil
	} else if !os.IsNotExist(err) {
		return "", noCleanup, fmt.Errorf("check alert audio: %w", err)
	}

	data, err := bundledAlertAudio.ReadFile(filepath.ToSlash(filepath.Join("audio", name)))
	if err != nil {
		return "", noCleanup, fmt.Errorf("bundled alert audio is missing: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0755); err == nil {
		file, createErr := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
		if createErr == nil {
			_, writeErr := file.Write(data)
			closeErr := file.Close()
			if writeErr == nil && closeErr == nil {
				return path, noCleanup, nil
			}
			_ = os.Remove(path)
		} else if os.IsExist(createErr) {
			return path, noCleanup, nil
		}
	}

	file, err := os.CreateTemp("", "weq-dp-alert-*.wav")
	if err != nil {
		return "", noCleanup, fmt.Errorf("create temporary alert audio: %w", err)
	}
	tempPath := file.Name()
	if _, err = file.Write(data); err != nil {
		_ = file.Close()
		_ = os.Remove(tempPath)
		return "", noCleanup, fmt.Errorf("write temporary alert audio: %w", err)
	}
	if err = file.Close(); err != nil {
		_ = os.Remove(tempPath)
		return "", noCleanup, fmt.Errorf("close temporary alert audio: %w", err)
	}
	return tempPath, func() { _ = os.Remove(tempPath) }, nil
}

// FetchLatestCWAEEW reads the newest message written by CWA's official EEW
// receiver. It deliberately avoids unofficial network relays.
func (a *App) FetchLatestCWAEEW() (string, error) {
	directories := []string{`C:\CWA\EQ\ALARM`, `C:\CWA\EQ\XML`}
	var newestPath string
	var newestTime time.Time
	for _, directory := range directories {
		entries, err := os.ReadDir(directory)
		if err != nil {
			continue
		}
		for _, entry := range entries {
			if entry.IsDir() {
				continue
			}
			name := strings.ToUpper(entry.Name())
			if !strings.HasSuffix(name, ".XML") || (!strings.HasPrefix(name, "CWA-EEW") && !strings.HasPrefix(name, "CWB-EEW")) {
				continue
			}
			info, err := entry.Info()
			if err != nil || info.Size() <= 0 || info.Size() > 2<<20 {
				continue
			}
			if newestPath == "" || info.ModTime().After(newestTime) {
				newestPath = filepath.Join(directory, entry.Name())
				newestTime = info.ModTime()
			}
		}
	}
	if newestPath == "" {
		return "", fmt.Errorf("no CWA EEW receiver message found")
	}
	body, err := os.ReadFile(newestPath)
	if err != nil {
		return "", fmt.Errorf("read CWA EEW receiver message: %w", err)
	}
	return string(body), nil
}

func (a *App) FetchFeed(url string) (string, error) {
	if !allowedFeeds[url] {
		return "", fmt.Errorf("feed is not allowlisted")
	}
	if url == "geonet://earthquake" {
		url = "https://api.geonet.org.nz/quake?MMI=-1"
	}
	if url == "shakealert://eew" {
		url = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/shakealert.geojson"
	}
	if url == "mangxu://earthquake" {
		url = "https://ws.mangxufurry.cc.cd/agency/all/json"
	}
	if url == "cwa://earthquake" {
		return a.fetchCWAFeed()
	}
	if url == "bmkg://earthquake" {
		return a.fetchBMKGFeed()
	}
	if url == "emsc://earthquake" || url == "gfz://earthquake" || url == "ingv://earthquake" {
		end := time.Now().UTC()
		start := end.AddDate(0, 0, -31)
		limit := "500"
		requestTimeout := 12 * time.Second
		base := "https://geofon.gfz.de/fdsnws/event/1/query"
		if url == "emsc://earthquake" {
			base = "https://www.seismicportal.eu/fdsnws/event/1/query"
		}
		if url == "ingv://earthquake" {
			base = "https://webservices.ingv.it/fdsnws/event/1/query"
		}
		if url == "gfz://earthquake" {
			// Preserve the full GFZ list while allowing its request more time to finish.
			requestTimeout = 20 * time.Second
		}
		values := neturl.Values{"format": {"text"}, "minmag": {"2.5"}, "limit": {limit}, "orderby": {"time"}, "starttime": {start.Format("2006-01-02T15:04:05")}, "endtime": {end.Format("2006-01-02T15:04:05")}}
		url = base + "?" + values.Encode()
		client := &http.Client{Timeout: requestTimeout}
		req, err := http.NewRequestWithContext(a.ctx, http.MethodGet, url, nil)
		if err != nil {
			return "", err
		}
		req.Header.Set("User-Agent", "WEQ-DP-Realtime-Earthquake/1.0")
		res, err := client.Do(req)
		if err != nil {
			return "", err
		}
		defer res.Body.Close()
		if res.StatusCode < 200 || res.StatusCode >= 300 {
			return "", fmt.Errorf("feed returned %s", res.Status)
		}
		body, err := io.ReadAll(io.LimitReader(res.Body, 12<<20))
		if err != nil {
			return "", err
		}
		return string(body), nil
	}
	if url == "ssn://earthquake" {
		return a.fetchSSNFeed()
	}
	client := &http.Client{Timeout: 12 * time.Second}
	req, err := http.NewRequestWithContext(a.ctx, http.MethodGet, url, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "WEQ-DP-Realtime-Earthquake/1.0")
	if strings.HasPrefix(url, "https://api.geonet.org.nz/quake?") {
		req.Header.Set("Accept", "application/vnd.geo+json;version=2")
	}
	res, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return "", fmt.Errorf("feed returned %s", res.Status)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, 12<<20))
	if err != nil {
		return "", err
	}
	return string(body), nil
}

func (a *App) fetchSSNFeed() (string, error) {
	end := time.Now().UTC()
	start := end.AddDate(0, 0, -31)
	values := neturl.Values{
		"format":       {"text"},
		"minmagnitude": {"2.5"},
		"limit":        {"500"},
		"orderby":      {"time"},
		"starttime":    {start.Format(time.RFC3339)},
		"endtime":      {end.Format(time.RFC3339)},
	}
	endpoints := []string{
		"https://sismodatos.ssn.unam.mx/fdsnws/event/1/query?" + values.Encode(),
		"https://www.ssn.unam.mx/rss/ultimos-sismos.xml",
		"http://www.ssn.unam.mx/rss/ultimos-sismos.xml",
		"https://www.ssn.unam.mx/sismicidad/ultimos/",
	}
	client := &http.Client{Timeout: 8 * time.Second}
	var failures []string
	for _, endpoint := range endpoints {
		req, err := http.NewRequestWithContext(a.ctx, http.MethodGet, endpoint, nil)
		if err != nil {
			failures = append(failures, endpoint+": "+err.Error())
			continue
		}
		req.Header.Set("User-Agent", "WEQ-DP-Realtime-Earthquake/1.0")
		res, err := client.Do(req)
		if err != nil {
			failures = append(failures, endpoint+": "+err.Error())
			continue
		}
		body, readErr := io.ReadAll(io.LimitReader(res.Body, 12<<20))
		res.Body.Close()
		if readErr != nil {
			failures = append(failures, endpoint+": "+readErr.Error())
			continue
		}
		if res.StatusCode < 200 || res.StatusCode >= 300 {
			failures = append(failures, endpoint+": "+res.Status)
			continue
		}
		if len(bytes.TrimSpace(body)) == 0 {
			failures = append(failures, endpoint+": empty response")
			continue
		}
		return string(body), nil
	}
	return "", fmt.Errorf("all SSN endpoints failed: %s", strings.Join(failures, "; "))
}

func (a *App) fetchBMKGFeed() (string, error) {
	endpoints := []string{
		"https://data.bmkg.go.id/DataMKG/TEWS/autogempa.json",
		"https://data.bmkg.go.id/DataMKG/TEWS/gempaterkini.json",
		"https://data.bmkg.go.id/DataMKG/TEWS/gempadirasakan.json",
	}
	type response struct {
		endpoint string
		body     []byte
		err      error
	}
	responses := make(chan response, len(endpoints))
	client := &http.Client{Timeout: 8 * time.Second}
	for _, endpoint := range endpoints {
		go func(endpoint string) {
			req, err := http.NewRequestWithContext(a.ctx, http.MethodGet, endpoint, nil)
			if err != nil {
				responses <- response{endpoint: endpoint, err: err}
				return
			}
			req.Header.Set("User-Agent", "WEQ-DP-Realtime-Earthquake/1.0")
			res, err := client.Do(req)
			if err != nil {
				responses <- response{endpoint: endpoint, err: err}
				return
			}
			body, readErr := io.ReadAll(io.LimitReader(res.Body, 2<<20))
			res.Body.Close()
			if readErr != nil {
				responses <- response{endpoint: endpoint, err: readErr}
				return
			}
			if res.StatusCode < 200 || res.StatusCode >= 300 {
				responses <- response{endpoint: endpoint, err: fmt.Errorf("%s", res.Status)}
				return
			}
			responses <- response{endpoint: endpoint, body: body}
		}(endpoint)
	}
	rowsByEvent := make(map[string]map[string]interface{})
	var failures []string
	completed := 0
	// The three BMKG feeds can contain the same event with different fields.
	// Collect all responses first, then merge in endpoint order so network
	// response timing cannot make an unchanged event look revised on each poll.
	resultsByEndpoint := make(map[string]response, len(endpoints))
	for range endpoints {
		result := <-responses
		resultsByEndpoint[result.endpoint] = result
	}
	for _, endpoint := range endpoints {
		result := resultsByEndpoint[endpoint]
		if result.err != nil {
			failures = append(failures, result.endpoint+": "+result.err.Error())
			continue
		}
		var envelope struct {
			Infogempa struct {
				Gempa json.RawMessage `json:"gempa"`
			} `json:"Infogempa"`
		}
		if err := json.Unmarshal(result.body, &envelope); err != nil {
			failures = append(failures, result.endpoint+": invalid JSON: "+err.Error())
			continue
		}
		var events []map[string]interface{}
		if err := json.Unmarshal(envelope.Infogempa.Gempa, &events); err != nil {
			var single map[string]interface{}
			if err := json.Unmarshal(envelope.Infogempa.Gempa, &single); err != nil || single == nil {
				failures = append(failures, result.endpoint+": unexpected gempa data")
				continue
			}
			events = []map[string]interface{}{single}
		}
		completed++
		for _, event := range events {
			key := fmt.Sprint(event["DateTime"], "|", event["Coordinates"])
			if key != "<nil>|<nil>" {
				if existing, ok := rowsByEvent[key]; ok {
					for field, value := range event {
						existing[field] = value
					}
				} else {
					rowsByEvent[key] = event
				}
			}
		}
	}
	if completed == 0 {
		return "", fmt.Errorf("all BMKG earthquake feeds failed: %s", strings.Join(failures, "; "))
	}
	events := make([]map[string]interface{}, 0, len(rowsByEvent))
	for _, event := range rowsByEvent {
		events = append(events, event)
	}
	result, err := json.Marshal(map[string]interface{}{"Infogempa": map[string]interface{}{"gempa": events}})
	if err != nil {
		return "", err
	}
	return string(result), nil
}

func (a *App) ConfigureCWAAuthorization(apiKey string) error {
	apiKey = strings.TrimSpace(apiKey)
	if len(apiKey) < 20 || len(apiKey) > 160 || (!strings.HasPrefix(apiKey, "CWA-") && !strings.HasPrefix(apiKey, "CWB-")) {
		return fmt.Errorf("enter a valid CWA OpenData authorization key")
	}
	request, err := http.NewRequestWithContext(a.ctx, http.MethodGet, "https://opendata.cwa.gov.tw/api/v1/rest/datastore/E-A0015-001?limit=1&format=JSON", nil)
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", apiKey)
	request.Header.Set("User-Agent", "WEQ-DP-Realtime-Earthquake/3.5")
	response, err := (&http.Client{Timeout: 20 * time.Second}).Do(request)
	if err != nil {
		return fmt.Errorf("validate CWA authorization: %w", err)
	}
	defer response.Body.Close()
	body, err := io.ReadAll(io.LimitReader(response.Body, 2<<20))
	if err != nil {
		return err
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return fmt.Errorf("CWA authorization rejected: %s", response.Status)
	}
	var validation struct {
		Success string `json:"success"`
	}
	if err := json.Unmarshal(body, &validation); err != nil || !strings.EqualFold(validation.Success, "true") {
		return fmt.Errorf("CWA authorization could not be verified")
	}
	a.cwaMu.Lock()
	a.cwaKey = apiKey
	a.cwaMu.Unlock()
	return nil
}

func (a *App) fetchCWAFeed() (string, error) {
	a.cwaMu.RLock()
	key := a.cwaKey
	a.cwaMu.RUnlock()
	if key == "" {
		return "", fmt.Errorf("CWA authorization key is not configured")
	}
	datasets := []string{"E-A0015-001", "E-A0016-001"}
	allByDataset := make([][]json.RawMessage, len(datasets))
	errorsByDataset := make([]error, len(datasets))
	client := &http.Client{Timeout: 20 * time.Second}
	var wait sync.WaitGroup
	for index, dataset := range datasets {
		wait.Add(1)
		go func(index int, dataset string) {
			defer wait.Done()
			endpoint := "https://opendata.cwa.gov.tw/api/v1/rest/datastore/" + dataset + "?limit=20&format=JSON"
			request, err := http.NewRequestWithContext(a.ctx, http.MethodGet, endpoint, nil)
			if err != nil {
				errorsByDataset[index] = err
				return
			}
			request.Header.Set("Authorization", key)
			request.Header.Set("User-Agent", "WEQ-DP-Realtime-Earthquake/3.5")
			response, err := client.Do(request)
			if err != nil {
				errorsByDataset[index] = err
				return
			}
			body, readErr := io.ReadAll(io.LimitReader(response.Body, 8<<20))
			response.Body.Close()
			if readErr != nil {
				errorsByDataset[index] = readErr
				return
			}
			if response.StatusCode < 200 || response.StatusCode >= 300 {
				errorsByDataset[index] = fmt.Errorf("CWA %s returned %s", dataset, response.Status)
				return
			}
			var payload struct {
				Success string `json:"success"`
				Records struct {
					Earthquake []json.RawMessage `json:"Earthquake"`
				} `json:"records"`
			}
			if err := json.Unmarshal(body, &payload); err != nil || !strings.EqualFold(payload.Success, "true") {
				errorsByDataset[index] = fmt.Errorf("invalid CWA %s response", dataset)
				return
			}
			allByDataset[index] = payload.Records.Earthquake
		}(index, dataset)
	}
	wait.Wait()
	all := make([]json.RawMessage, 0, 40)
	for index := range datasets {
		if errorsByDataset[index] != nil {
			return "", errorsByDataset[index]
		}
		all = append(all, allByDataset[index]...)
	}
	encoded, err := json.Marshal(all)
	if err != nil {
		return "", err
	}
	return string(encoded), nil
}

func (a *App) Speak(text string) error {
	return a.SpeakLocalized(text, "en")
}

func speakWindowsOneCoreSpanish(text string) error {
	escaped := strings.ReplaceAll(text, "'", "''")
	script := "$ErrorActionPreference='Stop'; " +
		"Add-Type -AssemblyName System.Runtime.WindowsRuntime; " +
		"$null=[Windows.Media.SpeechSynthesis.SpeechSynthesizer,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime]; " +
		"$null=[Windows.Storage.Streams.DataReader,Windows.Storage.Streams,ContentType=WindowsRuntime]; " +
		"function Await-Operation($operation,$resultType){$method=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetGenericArguments().Count -eq 1 -and $_.GetParameters().Count -eq 1 } | Select-Object -First 1; $task=$method.MakeGenericMethod($resultType).Invoke($null,@($operation)); $task.Wait(); return $task.Result}; " +
		"$voice=[Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices | Where-Object { $_.Language -like 'es-MX*' } | Select-Object -First 1; " +
		"if(-not $voice){$voice=[Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices | Where-Object { $_.Language -like 'es-*' } | Select-Object -First 1}; " +
		"if(-not $voice){throw 'No Spanish Windows speech voice is installed'}; " +
		"$synth=[Windows.Media.SpeechSynthesis.SpeechSynthesizer]::new(); $synth.Voice=$voice; " +
		"$stream=Await-Operation ($synth.SynthesizeTextToStreamAsync('" + escaped + "')) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream]); " +
		"$reader=[Windows.Storage.Streams.DataReader]::new($stream.GetInputStreamAt(0)); $size=[uint32]$stream.Size; " +
		"[void](Await-Operation ($reader.LoadAsync($size)) ([uint32])); $bytes=New-Object byte[] $size; $reader.ReadBytes($bytes); " +
		"$path=Join-Path $env:TEMP ('weq-ssn-es-'+[guid]::NewGuid().ToString()+'.wav'); " +
		"try{[IO.File]::WriteAllBytes($path,$bytes); $player=[System.Media.SoundPlayer]::new($path); $player.PlaySync(); $player.Dispose()}finally{Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue; $reader.Dispose(); $synth.Dispose(); $stream.Dispose()}"
	cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	output, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("Windows Spanish voice synthesis: %w: %s", err, strings.TrimSpace(string(output)))
	}
	return nil
}

func (a *App) SpeakLocalized(text, language string) error {
	if len(text) > 500 {
		return fmt.Errorf("speech text too long")
	}
	allowed := map[string]bool{"en": true, "zh": true, "it": true, "ms": true, "es": true, "id": true}
	if !allowed[language] {
		return fmt.Errorf("unsupported speech language")
	}
	var oneCoreErr error
	if language == "es" {
		if err := speakWindowsOneCoreSpanish(text); err == nil {
			return nil
		} else {
			oneCoreErr = err
		}
	}
	escaped := strings.ReplaceAll(text, "'", "''")
	script := "Add-Type -AssemblyName System.Speech; " +
		"$v=New-Object System.Speech.Synthesis.SpeechSynthesizer; " +
		"$all=@($v.GetInstalledVoices() | Where-Object {$_.Enabled}); " +
		"$voice=$all | Where-Object {$_.VoiceInfo.Culture.Name -like '" + language + "*'} | Select-Object -First 1; " +
		"if(-not $voice -and '" + language + "' -eq 'es'){throw 'No Spanish Windows speech voice is available to this app'}; " +
		"if(-not $voice){$voice=$all | Where-Object {$_.VoiceInfo.Culture.Name -eq 'en-US'} | Select-Object -First 1}; " +
		"if(-not $voice){$voice=$all | Where-Object {$_.VoiceInfo.Culture.Name -like 'en-*'} | Select-Object -First 1}; " +
		"if(-not $voice){$voice=$all | Select-Object -First 1}; " +
		"if(-not $voice){throw 'No Windows speech voice is installed'}; " +
		"$v.SelectVoice($voice.VoiceInfo.Name); $v.Speak('" + escaped + "')"
	cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	if err := cmd.Run(); err != nil && oneCoreErr != nil {
		return fmt.Errorf("OneCore Spanish TTS failed (%v); Windows desktop speech failed: %w", oneCoreErr, err)
	} else {
		return err
	}
}

func validElevenVoiceID(voiceID string) bool {
	if len(voiceID) < 10 || len(voiceID) > 64 {
		return false
	}
	for _, r := range voiceID {
		if !(r >= 'a' && r <= 'z') && !(r >= 'A' && r <= 'Z') && !(r >= '0' && r <= '9') && r != '-' && r != '_' {
			return false
		}
	}
	return true
}

func (a *App) ConfigureElevenLabs(apiKey, englishVoice, malayVoice, chineseVoice, spanishVoice, italianVoice string) error {
	apiKey = strings.TrimSpace(apiKey)
	if len(apiKey) < 20 || len(apiKey) > 256 {
		return fmt.Errorf("invalid ElevenLabs API key")
	}
	voices := map[string]string{
		"en": strings.TrimSpace(englishVoice),
		"ms": strings.TrimSpace(malayVoice),
		"zh": strings.TrimSpace(chineseVoice),
		"es": strings.TrimSpace(spanishVoice),
		"it": strings.TrimSpace(italianVoice),
	}
	for language, voiceID := range voices {
		if !validElevenVoiceID(voiceID) {
			return fmt.Errorf("invalid %s ElevenLabs voice ID", language)
		}
	}
	a.elevenMu.Lock()
	a.elevenKey, a.elevenVoices = apiKey, voices
	a.elevenMu.Unlock()
	return nil
}

func (a *App) SpeakElevenLabs(text, language string) (string, error) {
	if len(text) > 500 {
		return "", fmt.Errorf("speech text too long")
	}
	allowed := map[string]bool{"en": true, "zh": true, "it": true, "ms": true, "es": true}
	if !allowed[language] {
		return "", fmt.Errorf("unsupported speech language")
	}
	a.elevenMu.RLock()
	key, voiceID := a.elevenKey, a.elevenVoices[language]
	a.elevenMu.RUnlock()
	if key == "" || voiceID == "" {
		return "", fmt.Errorf("ElevenLabs is not configured")
	}
	payload := map[string]any{
		"text":          text,
		"model_id":      "eleven_flash_v2_5",
		"language_code": language,
		"voice_settings": map[string]float64{
			"stability":        0.58,
			"similarity_boost": 0.78,
		},
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	endpoint := "https://api.elevenlabs.io/v1/text-to-speech/" + neturl.PathEscape(voiceID) + "?output_format=mp3_44100_128"
	req, err := http.NewRequestWithContext(a.ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("xi-api-key", key)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "audio/mpeg")
	res, err := (&http.Client{Timeout: 25 * time.Second}).Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 5<<20))
	if err != nil {
		return "", err
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return "", fmt.Errorf("ElevenLabs returned %s: %s", res.Status, strings.TrimSpace(string(data)))
	}
	return base64.StdEncoding.EncodeToString(data), nil
}

func validAzureRegion(region string) bool {
	if len(region) < 3 || len(region) > 32 {
		return false
	}
	for _, r := range region {
		if !(r >= 'a' && r <= 'z') && !(r >= '0' && r <= '9') {
			return false
		}
	}
	return true
}

func (a *App) ConfigureAzureTTS(apiKey, region, englishVoice, malayVoice, chineseVoice, spanishVoice, italianVoice string) error {
	apiKey = strings.TrimSpace(apiKey)
	region = strings.ToLower(strings.TrimSpace(region))
	if len(apiKey) < 20 || len(apiKey) > 256 {
		return fmt.Errorf("enter a valid Azure Speech key")
	}
	if !validAzureRegion(region) {
		return fmt.Errorf("enter the Azure region identifier, for example eastus")
	}
	voices := map[string]string{
		"en": strings.TrimSpace(englishVoice), "ms": strings.TrimSpace(malayVoice),
		"zh": strings.TrimSpace(chineseVoice), "es": strings.TrimSpace(spanishVoice),
		"it": strings.TrimSpace(italianVoice),
	}
	endpoint := "https://" + region + ".tts.speech.microsoft.com/cognitiveservices/voices/list"
	req, err := http.NewRequestWithContext(a.ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Ocp-Apim-Subscription-Key", apiKey)
	res, err := (&http.Client{Timeout: 20 * time.Second}).Do(req)
	if err != nil {
		return fmt.Errorf("could not contact Azure Speech: %w", err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 2<<20))
	if err != nil {
		return err
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return fmt.Errorf("Azure Speech setup failed: %s", res.Status)
	}
	var catalog []struct {
		ShortName string `json:"ShortName"`
	}
	if err := json.Unmarshal(data, &catalog); err != nil {
		return fmt.Errorf("Azure returned an invalid voice list")
	}
	available := make(map[string]bool, len(catalog))
	for _, voice := range catalog {
		available[voice.ShortName] = true
	}
	for language, voice := range voices {
		if voice == "" || !available[voice] {
			return fmt.Errorf("Azure voice %s is unavailable for %s", voice, language)
		}
	}
	a.azureMu.Lock()
	a.azureKey, a.azureRegion, a.azureVoices = apiKey, region, voices
	a.azureMu.Unlock()
	return nil
}

func (a *App) SpeakAzure(text, language string) (string, error) {
	if len(text) > 500 {
		return "", fmt.Errorf("speech text too long")
	}
	if !map[string]bool{"en": true, "ms": true, "zh": true, "es": true, "it": true}[language] {
		return "", fmt.Errorf("unsupported speech language")
	}
	a.azureMu.RLock()
	key, region, voice := a.azureKey, a.azureRegion, a.azureVoices[language]
	a.azureMu.RUnlock()
	if key == "" || region == "" || voice == "" {
		return "", fmt.Errorf("Azure Speech is not configured")
	}
	locale := map[string]string{"en": "en-US", "ms": "ms-MY", "zh": "zh-CN", "es": "es-MX", "it": "it-IT"}[language]
	voiceParts := strings.Split(voice, "-")
	if len(voiceParts) >= 3 {
		// Keep SSML locale aligned with the selected voice (for example zh-TW).
		locale = voiceParts[0] + "-" + voiceParts[1]
	}
	ssml := `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="` + locale + `"><voice name="` + html.EscapeString(voice) + `">` + html.EscapeString(text) + `</voice></speak>`
	endpoint := "https://" + region + ".tts.speech.microsoft.com/cognitiveservices/v1"
	req, err := http.NewRequestWithContext(a.ctx, http.MethodPost, endpoint, strings.NewReader(ssml))
	if err != nil {
		return "", err
	}
	req.Header.Set("Ocp-Apim-Subscription-Key", key)
	req.Header.Set("Content-Type", "application/ssml+xml")
	req.Header.Set("X-Microsoft-OutputFormat", "audio-24khz-48kbitrate-mono-mp3")
	req.Header.Set("User-Agent", "WEQ-DP-Realtime-Earthquake/1.0")
	res, err := (&http.Client{Timeout: 30 * time.Second}).Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if err != nil {
		return "", err
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		message := strings.TrimSpace(string(data))
		if len(message) > 320 {
			message = message[:320] + "…"
		}
		return "", fmt.Errorf("Azure Speech returned %s: %s", res.Status, message)
	}
	return base64.StdEncoding.EncodeToString(data), nil
}

func (a *App) ConfigureGoogleTTS(apiKey, englishVoice, malayVoice, chineseVoice, spanishVoice, italianVoice string) error {
	apiKey = strings.TrimSpace(apiKey)
	if len(apiKey) < 20 || len(apiKey) > 256 {
		return fmt.Errorf("enter a valid Gemini API key")
	}
	voices := map[string]string{
		"en": englishVoice, "ms": malayVoice, "zh": chineseVoice,
		"es": spanishVoice, "it": italianVoice,
	}
	allowed := map[string]bool{"Charon": true, "Kore": true, "Iapetus": true, "Gacrux": true, "Schedar": true, "Rasalgethi": true, "Sulafat": true, "Achird": true, "Aoede": true, "Orus": true}
	for language, voice := range voices {
		voice = strings.TrimSpace(voice)
		if !allowed[voice] {
			return fmt.Errorf("unsupported %s Gemini voice", language)
		}
		voices[language] = voice
	}
	check, err := http.NewRequestWithContext(a.ctx, http.MethodGet, "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts", nil)
	if err != nil {
		return err
	}
	check.Header.Set("X-Goog-Api-Key", apiKey)
	res, err := (&http.Client{Timeout: 15 * time.Second}).Do(check)
	if err != nil {
		return fmt.Errorf("could not contact Gemini TTS: %w", err)
	}
	defer res.Body.Close()
	response, err := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	if err != nil {
		return err
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return fmt.Errorf("Gemini setup failed: %s", googleErrorMessage(response, res.Status))
	}
	a.googleMu.Lock()
	a.googleKey, a.googleVoices = apiKey, voices
	a.googleMu.Unlock()
	return nil
}

func googleErrorMessage(data []byte, fallback string) string {
	var result struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(data, &result) == nil && strings.TrimSpace(result.Error.Message) != "" {
		message := strings.TrimSpace(result.Error.Message)
		if len(message) > 320 {
			message = message[:320] + "…"
		}
		return message
	}
	return fallback
}

func (a *App) SpeakGoogle(text, language string) (string, error) {
	if len(text) > 500 {
		return "", fmt.Errorf("speech text too long")
	}
	a.googleMu.RLock()
	key, voice := a.googleKey, a.googleVoices[language]
	a.googleMu.RUnlock()
	if key == "" || voice == "" {
		return "", fmt.Errorf("Gemini TTS is not configured")
	}
	if !map[string]bool{"en": true, "ms": true, "zh": true, "es": true, "it": true}[language] {
		return "", fmt.Errorf("unsupported speech language")
	}
	payload := map[string]any{
		"contents": []any{map[string]any{"parts": []any{map[string]string{"text": text}}}},
		"generationConfig": map[string]any{
			"responseModalities": []string{"AUDIO"},
			"speechConfig":       map[string]any{"voiceConfig": map[string]any{"prebuiltVoiceConfig": map[string]string{"voiceName": voice}}},
		},
	}
	body, _ := json.Marshal(payload)
	req, err := http.NewRequestWithContext(a.ctx, http.MethodPost, "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Goog-Api-Key", key)
	res, err := (&http.Client{Timeout: 45 * time.Second}).Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if err != nil {
		return "", err
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return "", fmt.Errorf("Gemini TTS failed: %s", googleErrorMessage(data, res.Status))
	}
	var result struct {
		Candidates []struct {
			Content struct {
				Parts []struct {
					InlineData struct {
						Data string `json:"data"`
					} `json:"inlineData"`
				} `json:"parts"`
			} `json:"content"`
		} `json:"candidates"`
	}
	if err = json.Unmarshal(data, &result); err != nil {
		return "", err
	}
	if len(result.Candidates) == 0 || len(result.Candidates[0].Content.Parts) == 0 || result.Candidates[0].Content.Parts[0].InlineData.Data == "" {
		return "", fmt.Errorf("Gemini TTS returned no audio")
	}
	pcm, err := base64.StdEncoding.DecodeString(result.Candidates[0].Content.Parts[0].InlineData.Data)
	if err != nil {
		return "", fmt.Errorf("invalid Gemini audio: %w", err)
	}
	return base64.StdEncoding.EncodeToString(wavFromPCM(pcm, 24000, 1, 16)), nil
}

func wavFromPCM(pcm []byte, sampleRate, channels, bits int) []byte {
	dataSize := uint32(len(pcm))
	byteRate := uint32(sampleRate * channels * bits / 8)
	blockAlign := uint16(channels * bits / 8)
	buf := bytes.NewBuffer(make([]byte, 0, 44+len(pcm)))
	buf.WriteString("RIFF")
	writeLE32(buf, 36+dataSize)
	buf.WriteString("WAVEfmt ")
	writeLE32(buf, 16)
	writeLE16(buf, 1)
	writeLE16(buf, uint16(channels))
	writeLE32(buf, uint32(sampleRate))
	writeLE32(buf, byteRate)
	writeLE16(buf, blockAlign)
	writeLE16(buf, uint16(bits))
	buf.WriteString("data")
	writeLE32(buf, dataSize)
	buf.Write(pcm)
	return buf.Bytes()
}

func writeLE16(buf *bytes.Buffer, value uint16) { buf.Write([]byte{byte(value), byte(value >> 8)}) }
func writeLE32(buf *bytes.Buffer, value uint32) {
	buf.Write([]byte{byte(value), byte(value >> 8), byte(value >> 16), byte(value >> 24)})
}
