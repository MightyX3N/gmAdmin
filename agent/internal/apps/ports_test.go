package apps

import (
	"strings"
	"testing"
)

func TestRemapPorts(t *testing.T) {
	in := "services:\n  web:\n    image: nginx\n    ports:\n      - 8090:80\n      - \"127.0.0.1:9000:9000/udp\"\n      - target: 443\n        published: 8443\n"
	out, err := RemapPorts(in, map[string]int{"8090/tcp": 8091, "9000/udp": 9001, "8443/tcp": 8444})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"8091:80"`, `"127.0.0.1:9001:9000/udp"`, "published: 8444", "image: nginx"} {
		if !strings.Contains(out, want) {
			t.Fatalf("missing %s in:\n%s", want, out)
		}
	}
	if _, err := RemapPorts(in, map[string]int{"1234/tcp": 1}); err == nil {
		t.Fatal("a port the file doesn't publish should fail")
	}
}

func TestAddDropPorts(t *testing.T) {
	in := "services:\n  web:\n    image: x\n    ports:\n      - \"8096:8096\"\n      - \"7359:7359/udp\"\n  db:\n    image: y\n"
	out, err := addDropPorts(in, []AddPort{{Service: "db", Container: 5432, Host: 15432, Proto: "tcp"}}, []string{"7359/udp"})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(out, "7359") || !strings.Contains(out, "15432:5432/tcp") || !strings.Contains(out, "8096:8096") {
		t.Fatalf("unexpected:\n%s", out)
	}
	js := `{"services":[{"name":"jellyfin","isMain":true,"internalPort":8096,"addPorts":[{"hostPort":7359,"containerPort":7359,"udp":true,"tcp":false},{"hostPort":1900,"containerPort":1900,"udp":true,"tcp":false}]}]}`
	o2, err := editRuntipiPorts(js, AppSettings{Ports: map[string]int{"1900/udp": 1901}, DropPorts: []string{"7359/udp"}, AddPorts: []AddPort{{Service: "jellyfin", Container: 8920, Host: 18920, Proto: "tcp"}}})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(o2, "7359") || !strings.Contains(o2, "1901") || !strings.Contains(o2, "18920") {
		t.Fatalf("unexpected:\n%s", o2)
	}
}
