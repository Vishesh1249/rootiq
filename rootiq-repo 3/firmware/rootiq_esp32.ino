// ROOT IQ ESP32 firmware. Libraries: ArduinoJson (v7). Board: ESP32 Dev Module.
// Wiring: capacitive sensor AOUT -> GPIO34 (3.3V, GND). Relay IN -> GPIO26 (active-LOW module). Pump via relay COM/NO on its own supply.
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
const char* WIFI_SSID="YOUR_WIFI"; const char* WIFI_PASS="YOUR_PASS";
const char* API="https://YOUR-SERVER";           // HTTPS strongly recommended
const char* DEVICE_KEY="rk_PASTE_KEY_FROM_APP";
const int SENSOR_PIN=34, RELAY_PIN=26;
const int RAW_DRY=3200, RAW_WET=1400;             // CALIBRATE: raw ADC in air (dry) and in water (wet)
const unsigned long HARD_MAX_RUN_MS=30UL*60*1000; // hardware-side cap, independent of the server
const unsigned long NET_LOSS_OFF_MS=2UL*60*1000;  // pump off if server unreachable this long
bool pumpOn=false; unsigned long pumpStart=0, pumpLimit=0, lastOk=0, tRead=0, tCmd=0, tHealth=0; int lastCmdId=-1;
void relay(bool on){ pumpOn=on; digitalWrite(RELAY_PIN,on?LOW:HIGH); if(on) pumpStart=millis(); }
bool call(const char* method,const char* path,const String& body,JsonDocument& out){
  WiFiClientSecure c; c.setInsecure(); // replace with c.setCACert(ROOT_CA) in production
  HTTPClient h; h.setTimeout(6000); if(!h.begin(c,String(API)+path)) return false;
  h.addHeader("Authorization",String("Bearer ")+DEVICE_KEY); h.addHeader("Content-Type","application/json");
  int code=String(method)=="GET"?h.GET():h.POST(body); bool ok=code>=200&&code<300;
  if(ok){ lastOk=millis(); deserializeJson(out,h.getString()); } h.end(); return ok; }
void report(int cmdId){ JsonDocument d,o; d["on"]=pumpOn; d["minutes"]=pumpLimit/60000; if(cmdId>=0) d["command_id"]=cmdId; String s; serializeJson(d,s); call("POST","/api/device/pump-status",s,o); }
void setup(){ pinMode(RELAY_PIN,OUTPUT); digitalWrite(RELAY_PIN,HIGH); analogReadResolution(12); WiFi.mode(WIFI_STA); WiFi.begin(WIFI_SSID,WIFI_PASS); lastOk=millis(); }
void loop(){
  unsigned long n=millis();
  if(WiFi.status()!=WL_CONNECTED){ WiFi.reconnect(); }
  // FAIL-SAFE: local limits always win
  if(pumpOn && (n-pumpStart>=pumpLimit || n-pumpStart>=HARD_MAX_RUN_MS || n-lastOk>=NET_LOSS_OFF_MS)){ relay(false); report(-1); }
  if(n-tRead>=30000){ tRead=n; long sum=0; for(int i=0;i<16;i++){ sum+=analogRead(SENSOR_PIN); delay(5);} int raw=sum/16;
    bool valid = raw>200 && raw<4000;                    // 0 or full-scale usually means unplugged/shorted
    float pct = constrain((RAW_DRY-raw)*100.0/(RAW_DRY-RAW_WET),0,100);
    JsonDocument d,o; d["valid"]=valid; if(valid) d["moisture"]=pct; else d["moisture"]=nullptr; String s; serializeJson(d,s); call("POST","/api/device/readings",s,o);
    if(!valid && pumpOn){ relay(false); report(-1); } }   // never run the pump blind
  if(n-tHealth>=60000){ tHealth=n; JsonDocument d,o; d["rssi"]=WiFi.RSSI(); d["uptime_s"]=n/1000; d["fw"]="1.0.0"; int r=analogRead(SENSOR_PIN); d["sensor_ok"]=(r>200&&r<4000); String s; serializeJson(d,s); call("POST","/api/device/health",s,o); }
  if(n-tCmd>=5000){ tCmd=n; JsonDocument o; if(call("GET","/api/device/commands","",o) && !o["command"].isNull()){
      int id=o["command"]["id"]; const char* a=o["command"]["action"]; int mins=o["command"]["minutes"]|0; int maxm=o["max_min"]|30;
      if(id!=lastCmdId){ lastCmdId=id;
        if(String(a)=="ON" && !pumpOn){ if(mins<1) mins=1; if(mins>maxm) mins=maxm; pumpLimit=(unsigned long)mins*60000UL; relay(true); }
        else if(String(a)=="OFF"){ relay(false); }
        report(id); } } }
  delay(50);
}
