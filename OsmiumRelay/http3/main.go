package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"os"
	"strings"
	"sync/atomic"
	"time"

	"github.com/quic-go/quic-go/http3"
)

type proxyErrors struct{}

func (proxyErrors) Write(message []byte) (int, error) {
	if strings.HasSuffix(strings.TrimSpace(string(message)), context.Canceled.Error()) {
		return len(message), nil
	}
	return os.Stderr.Write(message)
}

type credentials struct {
	cert     tls.Certificate
	upstream *http.Transport
}

func load() (*credentials, error) {
	cert, err := tls.LoadX509KeyPair(os.Getenv("H3_CERT"), os.Getenv("H3_KEY"))
	if err != nil {
		return nil, err
	}
	leaf, err := x509.ParseCertificate(cert.Certificate[0])
	if err != nil {
		return nil, err
	}
	roots := x509.NewCertPool()
	roots.AddCert(leaf)
	var name string
	if len(leaf.DNSNames) > 0 {
		name = strings.Replace(leaf.DNSNames[0], "*", "h3", 1)
	} else if len(leaf.IPAddresses) > 0 {
		name = leaf.IPAddresses[0].String()
	} else {
		return nil, fmt.Errorf("missing subject alternative name")
	}
	return &credentials{cert: cert, upstream: &http.Transport{
		ForceAttemptHTTP2: true, DisableCompression: true, IdleConnTimeout: 30 * time.Second,
		MaxIdleConnsPerHost: 32, TLSHandshakeTimeout: 4 * time.Second,
		DialContext:     (&net.Dialer{Timeout: 4 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		TLSClientConfig: &tls.Config{ServerName: name, RootCAs: roots, MinVersion: tls.VersionTLS12},
	}}, nil
}

type transport struct{ current atomic.Pointer[credentials] }

func (t *transport) RoundTrip(r *http.Request) (*http.Response, error) {
	return t.current.Load().upstream.RoundTrip(r)
}

func main() {
	secret, origin, listen := os.Getenv("H3_CHANNEL"), os.Getenv("H3_ORIGIN"), os.Getenv("H3_LISTEN")
	if len(secret) != 64 || origin == "" || listen == "" {
		log.Fatal("Missing HTTP/3 settings")
	}
	relay := os.Getenv("H3_ROLE") == "relay"
	config, err := load()
	if err != nil {
		log.Fatal(err)
	}
	pool := &transport{}
	pool.current.Store(config)
	go func() {
		for range time.Tick(time.Minute) {
			c, err := load()
			if err == nil && string(c.cert.Certificate[0]) != string(pool.current.Load().cert.Certificate[0]) {
				old := pool.current.Swap(c)
				old.upstream.CloseIdleConnections()
			}
		}
	}()
	proxy := &httputil.ReverseProxy{
		Transport: pool, FlushInterval: -1, ErrorLog: log.New(proxyErrors{}, "", log.LstdFlags),
		Rewrite: func(p *httputil.ProxyRequest) {
			ip, _, _ := net.SplitHostPort(p.In.RemoteAddr)
			p.Out.URL.Scheme = "https"
			p.Out.URL.Host = origin
			p.Out.Host = p.In.Host
			for k := range p.Out.Header {
				key := strings.ToLower(k)
				if strings.HasPrefix(key, "x-forwarded-") || strings.HasPrefix(key, "cf-") || strings.HasPrefix(key, "x-geo-") || key == "x-real-ip" || key == "forwarded" {
					p.Out.Header.Del(k)
				}
			}
			p.Out.Header.Set("X-Osmium-Edge", secret)
			p.Out.Header.Set("X-Osmium-Edge-Address", ip)
		},
		ModifyResponse: func(r *http.Response) error { r.Header.Del("Alt-Svc"); return nil },
	}
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path
		if r.URL.RawPath != "" || (relay && path != "/relay" && path != "/relay-audio" && path != "/relay-ping") || (!relay && path != "/api/v2/signal" && path != "/internal/community-relay") {
			w.Header().Set("Alt-Svc", "clear")
			w.WriteHeader(http.StatusMisdirectedRequest)
			return
		}
		if r.Method == "POST" && (!relay || r.Header.Get("X-Osmium-Stream") != "1") {
			r.Body = http.MaxBytesReader(w, r.Body, 262144)
		}
		proxy.ServeHTTP(w, r)
	})
	conn, err := net.ListenPacket("udp", listen)
	if err != nil {
		log.Fatal(err)
	}
	server := &http3.Server{Handler: handler, MaxHeaderBytes: 32768, IdleTimeout: 35 * time.Second, TLSConfig: &tls.Config{
		MinVersion: tls.VersionTLS13, GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
			return &pool.current.Load().cert, nil
		},
	}}
	go func() {
		_, _ = io.Copy(io.Discard, os.Stdin)
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		_ = server.Shutdown(ctx)
	}()
	fmt.Println("ready")
	if err := server.Serve(conn); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
