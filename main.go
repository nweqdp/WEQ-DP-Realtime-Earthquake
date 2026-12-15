package main

import (
	"context"
	"embed"
	"log"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/windows"
)

//go:embed all:frontend/dist
var assets embed.FS

func main() {
	app := NewApp()
	err := wails.Run(&options.App{
		Title:            "WEQ-DP Realtime Earthquake",
		Width:            1440,
		Height:           900,
		MinWidth:         1000,
		MinHeight:        650,
		DisableResize:    false,
		Frameless:        false,
		BackgroundColour: &options.RGBA{R: 7, G: 12, B: 18, A: 1},
		AssetServer:      &assetserver.Options{Assets: assets},
		OnStartup:        app.startup,
		OnShutdown:       func(ctx context.Context) { app.StopStationStream(); app.StopHistoricalReplay(); _ = app.StopIIGEAWebhook() },
		Bind:             []interface{}{app},
		Windows: &windows.Options{
			WebviewIsTransparent: false,
			WindowIsTranslucent:  false,
			Theme:                windows.Dark,
		},
	})
	if err != nil {
		log.Fatal(err)
	}
}
