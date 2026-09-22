import React, { useState, useEffect, useRef } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, ScrollView,
  StyleSheet, SafeAreaView, ActivityIndicator, Alert, StatusBar
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const API = 'http://144.172.119.113:3001';

const SERVICE_ICONS = { whatsapp: '💬', telegram: '✈️', google: '🔍', facebook: '📘', instagram: '📸', twitter: '🐦', discord: '🎮', tiktok: '🎵' };

export default function App() {
  const [screen, setScreen] = useState('loading'); // loading | login | register | dashboard | activate
  const [token, setToken] = useState(null);
  const [balance, setBalance] = useState(null);
  const [services, setServices] = useState([]);
  const [countries, setCountries] = useState([]);
  const [selectedService, setSelectedService] = useState(null);
  const [activation, setActivation] = useState(null);
  const [busy, setBusy] = useState(false);
  const pollRef = useRef(null);

  // ── Auth ──────────────────────────────────────────────────────────────
  useEffect(() => {
    AsyncStorage.getItem('token').then(t => {
      if (t) { setToken(t); setScreen('dashboard'); }
      else setScreen('login');
    });
  }, []);

  useEffect(() => {
    if (token && screen === 'dashboard') {
      loadBalance();
      loadServices();
      loadCountries();
    }
  }, [token, screen]);

  async function api(path, opts = {}) {
    const res = await fetch(API + path, {
      ...opts,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(opts.headers || {})
      }
    });
    return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
  }

  async function loadBalance() {
    const { ok, data } = await api('/api/user/balance');
    if (ok) setBalance(data.balance);
  }

  async function loadServices() {
    const { ok, data } = await api('/api/services');
    if (ok) setServices(data);
  }

  async function loadCountries() {
    const { ok, data } = await api('/api/services/countries');
    if (ok) setCountries(data.filter(c => c.availableNumbers > 0));
  }

  // ── Activation flow ───────────────────────────────────────────────────
  async function activate(service) {
    setBusy(true);
    const country = countries[0]; // default: first available (US)
    const { ok, status, data } = await api('/api/activations', {
      method: 'POST',
      body: JSON.stringify({ serviceId: service.id, countryId: country?.code || 'us' })
    });
    setBusy(false);
    if (status === 402) {
      Alert.alert('Insufficient balance', `Need $${data.required}, you have $${data.current}. Add funds on the web app.`);
      return;
    }
    if (!ok) {
      Alert.alert('Could not activate', data.error || 'Try again');
      return;
    }
    setSelectedService(service);
    setActivation({ id: data.id, number: data.number, status: data.status, message: null, code: null });
    setBalance(data.remaining_balance);
    setScreen('activate');
    startPolling(data.id);
  }

  function startPolling(id) {
    stopPolling();
    pollRef.current = setInterval(async () => {
      const { ok, data } = await api(`/api/activations/${id}`);
      if (ok) {
        setActivation(a => a ? { ...a, ...data } : a);
        if (['smsReceived', 'expired', 'cancelled', 'failed'].includes(data.status)) {
          stopPolling();
          if (data.status === 'expired') loadBalance();
        }
      }
    }, 4000);
  }

  function stopPolling() {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  }

  async function cancelActivation() {
    if (!activation) return;
    stopPolling();
    const { ok, data } = await api(`/api/activations/${activation.id}/cancel`, { method: 'POST' });
    if (ok && data.refunded > 0) {
      Alert.alert('Cancelled', `$${data.refunded.toFixed(2)} refunded to your balance`);
      setBalance(data.balance);
    }
    setActivation(null);
    setScreen('dashboard');
  }

  async function logout() {
    stopPolling();
    await AsyncStorage.multiRemove(['token', 'refreshToken']);
    setToken(null);
    setScreen('login');
  }

  useEffect(() => () => stopPolling(), []);

  // ── Screens ───────────────────────────────────────────────────────────
  if (screen === 'loading') {
    return <View style={styles.center}><ActivityIndicator color="#6366f1" size="large" /></View>;
  }

  if (screen === 'login' || screen === 'register') {
    return <AuthScreen mode={screen} setScreen={setScreen} onAuth={async (t, r) => {
      await AsyncStorage.setItem('token', t);
      await AsyncStorage.setItem('refreshToken', r);
      setToken(t);
      setScreen('dashboard');
    }} />;
  }

  if (screen === 'activate' && activation) {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar barStyle="light-content" />
        <ScrollView contentContainerStyle={styles.pad}>
          <Text style={styles.h1}>{SERVICE_ICONS[selectedService?.id] || '📱'} {selectedService?.name}</Text>
          <View style={styles.card}>
            <Text style={styles.label}>Your number</Text>
            <Text style={styles.number}>{activation.number}</Text>
            <Text style={[styles.status, activation.status === 'smsReceived' && styles.statusOk]}>
              {activation.status === 'smsReceived' ? '✅ SMS received' :
               activation.status === 'cancelled' ? 'Cancelled' :
               activation.status === 'expired' ? 'Expired — refunded' : '⏳ Waiting for SMS…'}
            </Text>
            {activation.code ? <Text style={styles.code}>Code: {activation.code}</Text> : null}
            {activation.message ? <Text style={styles.msg}>{activation.message}</Text> : null}
          </View>
          {['smsRequested', 'retryRequested'].includes(activation.status) ? (
            <TouchableOpacity style={[styles.btn, styles.btnDanger]} onPress={cancelActivation}>
              <Text style={styles.btnText}>Cancel & Refund</Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity style={styles.btn} onPress={() => { setActivation(null); setScreen('dashboard'); }}>
              <Text style={styles.btnText}>Back to Services</Text>
            </TouchableOpacity>
          )}
        </ScrollView>
      </SafeAreaView>
    );
  }

  // Dashboard
  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" />
      <View style={styles.header}>
        <Text style={styles.logo}>Temp<Text style={{ color: '#818cf8' }}>SMS</Text></Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          <Text style={styles.balance}>${(balance ?? 0).toFixed(2)}</Text>
          <TouchableOpacity onPress={logout}><Text style={{ color: '#94a3b8' }}>Logout</Text></TouchableOpacity>
        </View>
      </View>
      <ScrollView contentContainerStyle={styles.pad}>
        <Text style={styles.h2}>Choose a service</Text>
        {busy && <ActivityIndicator color="#6366f1" style={{ marginVertical: 12 }} />}
        <View style={styles.grid}>
          {services.map(s => (
            <TouchableOpacity key={s.id} style={styles.serviceCard} onPress={() => !busy && activate(s)}>
              <Text style={{ fontSize: 28 }}>{SERVICE_ICONS[s.id] || '📱'}</Text>
              <Text style={styles.serviceName}>{s.name}</Text>
              <Text style={styles.servicePrice}>${s.price.toFixed(2)}</Text>
            </TouchableOpacity>
          ))}
        </View>
        {countries.length > 0 && (
          <Text style={styles.note}>
            Numbers: {countries.map(c => c.name).join(', ')} · Auto-refund if no SMS arrives
          </Text>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function AuthScreen({ mode, setScreen, onAuth }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const isLogin = mode === 'login';

  async function submit() {
    if (!email || !password) return Alert.alert('Missing fields', 'Enter email and password');
    if (!isLogin && password !== confirm) return Alert.alert('Mismatch', 'Passwords do not match');
    setBusy(true);
    try {
      const res = await fetch(`${API}/api/auth/${isLogin ? 'login' : 'register'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(isLogin ? { email, password } : { email, password, name: email.split('@')[0] })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed');
      onAuth(data.accessToken, data.refreshToken);
    } catch (e) {
      Alert.alert(isLogin ? 'Login failed' : 'Registration failed', e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" />
      <View style={[styles.pad, { justifyContent: 'center', flex: 1 }]}>
        <Text style={styles.logoBig}>Temp<Text style={{ color: '#818cf8' }}>SMS</Text></Text>
        <Text style={styles.sub}>Temporary numbers for SMS verification</Text>
        <TextInput style={styles.input} placeholder="Email" placeholderTextColor="#64748b"
          autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail} />
        <TextInput style={styles.input} placeholder="Password" placeholderTextColor="#64748b"
          secureTextEntry value={password} onChangeText={setPassword} />
        {!isLogin && (
          <TextInput style={styles.input} placeholder="Confirm password" placeholderTextColor="#64748b"
            secureTextEntry value={confirm} onChangeText={setConfirm} />
        )}
        <TouchableOpacity style={styles.btn} onPress={submit} disabled={busy}>
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.btnText}>{isLogin ? 'Sign In' : 'Create Account'}</Text>}
        </TouchableOpacity>
        <TouchableOpacity onPress={() => setScreen(isLogin ? 'register' : 'login')}>
          <Text style={styles.link}>{isLogin ? "No account? Create one" : 'Have an account? Sign in'}</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0f172a' },
  center: { flex: 1, backgroundColor: '#0f172a', alignItems: 'center', justifyContent: 'center' },
  pad: { padding: 20 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16, borderBottomWidth: 1, borderBottomColor: '#1e293b' },
  logo: { color: '#fff', fontSize: 22, fontWeight: '800' },
  logoBig: { color: '#fff', fontSize: 40, fontWeight: '800', textAlign: 'center' },
  sub: { color: '#94a3b8', textAlign: 'center', marginTop: 8, marginBottom: 32 },
  balance: { color: '#10b981', fontSize: 18, fontWeight: '700' },
  h1: { color: '#fff', fontSize: 24, fontWeight: '800', marginBottom: 16 },
  h2: { color: '#fff', fontSize: 18, fontWeight: '700', marginBottom: 14 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  serviceCard: { width: '30%', flexGrow: 1, backgroundColor: '#1e293b', borderRadius: 14, padding: 16, alignItems: 'center', gap: 6 },
  serviceName: { color: '#fff', fontWeight: '600', fontSize: 13 },
  servicePrice: { color: '#818cf8', fontWeight: '700' },
  card: { backgroundColor: '#1e293b', borderRadius: 16, padding: 24, alignItems: 'center', gap: 10, marginBottom: 20 },
  label: { color: '#94a3b8', fontSize: 13 },
  number: { color: '#fff', fontSize: 30, fontWeight: '800', letterSpacing: 1 },
  status: { color: '#f59e0b', fontWeight: '600' },
  statusOk: { color: '#10b981' },
  code: { color: '#fff', fontSize: 26, fontWeight: '800', marginTop: 8 },
  msg: { color: '#cbd5e1', textAlign: 'center', marginTop: 8 },
  input: { backgroundColor: '#1e293b', color: '#fff', borderRadius: 12, padding: 16, marginBottom: 14, fontSize: 16 },
  btn: { backgroundColor: '#6366f1', borderRadius: 12, padding: 16, alignItems: 'center', marginTop: 4 },
  btnDanger: { backgroundColor: '#ef4444' },
  btnText: { color: '#fff', fontWeight: '700', fontSize: 16 },
  link: { color: '#818cf8', textAlign: 'center', marginTop: 18 },
  note: { color: '#64748b', fontSize: 12, marginTop: 20, lineHeight: 18 }
});
