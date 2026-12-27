import { getSocket } from './socket';

// Optional relay server for networks where a direct connection fails: VITE_TURN_URL, VITE_TURN_USER, VITE_TURN_PASS.
export function iceServers(): RTCIceServer[] {
    const list: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
    const url = import.meta.env.VITE_TURN_URL;
    if (url) list.push({ urls: url, username: import.meta.env.VITE_TURN_USER, credential: import.meta.env.VITE_TURN_PASS });
    return list;
}

export interface LiveMonitorOptions {
    examId: string | number;
    attemptId: string | number;
    video: HTMLVideoElement;      // already playing the student's camera
    stream: MediaStream;          // the same camera (and microphone) stream
    onSpotCheck?: (active: boolean) => void;
    frameEveryMs?: number;
}

/** Student side: a small frame to the invigilator wall every few seconds, and an answer to a live spot-check call. */
export function startLiveMonitor(o: LiveMonitorOptions): () => void {
    const socket = getSocket();
    if (!socket) return () => {};
    let stopped = false;
    let pc: RTCPeerConnection | null = null;
    let staff = '';
    let pending: RTCIceCandidateInit[] = []; // candidates that arrive before the answer is set

    const sendFrame = () => {
        if (stopped || !o.video.videoWidth || !navigator.onLine) return;
        const w = 240;
        const c = document.createElement('canvas');
        c.width = w;
        c.height = Math.round((o.video.videoHeight / o.video.videoWidth) * w);
        c.getContext('2d')?.drawImage(o.video, 0, 0, c.width, c.height);
        socket.emit('live_frame', { examId: Number(o.examId), attemptId: Number(o.attemptId), image: c.toDataURL('image/jpeg', 0.5) });
    };
    const frameTimer = setInterval(sendFrame, o.frameEveryMs || 10000);
    const first = setTimeout(sendFrame, 2500);

    const hangUp = () => {
        pc?.close();
        pc = null;
        pending = [];
        if (staff) o.onSpotCheck?.(false);
        staff = '';
    };

    const onRequest = async (p: { examId: number; staffSocket: string }) => {
        if (stopped || Number(p.examId) !== Number(o.examId)) return;
        hangUp();
        staff = p.staffSocket;
        socket.emit('spot_request_seen', staff);
        o.onSpotCheck?.(true); // the student is always told when the invigilator is looking
        pc = new RTCPeerConnection({ iceServers: iceServers() });
        o.stream.getTracks().forEach(t => pc!.addTrack(t, o.stream));
        pc.onicecandidate = e => { if (e.candidate) socket.emit('spot_signal', { to: staff, data: { candidate: e.candidate } }); };
        pc.onconnectionstatechange = () => { if (pc && ['failed', 'closed', 'disconnected'].includes(pc.connectionState)) hangUp(); };
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        socket.emit('spot_signal', { to: staff, data: { sdp: pc.localDescription } });
    };
    const onSignal = async (p: { from: string; data: { sdp?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit; bye?: boolean } }) => {
        if (!pc || p.from !== staff) return;
        try {
            if (p.data.bye) hangUp();
            else if (p.data.sdp) {
                await pc.setRemoteDescription(p.data.sdp);
                for (const c of pending) await pc.addIceCandidate(c).catch(() => {});
                pending = [];
            } else if (p.data.candidate) {
                if (pc.remoteDescription) await pc.addIceCandidate(p.data.candidate);
                else pending.push(p.data.candidate);
            }
        } catch { /* a stale message from an ended call */ }
    };
    socket.on('spot_request', onRequest);
    socket.on('spot_signal', onSignal);

    return () => {
        stopped = true;
        clearInterval(frameTimer);
        clearTimeout(first);
        socket.off('spot_request', onRequest);
        socket.off('spot_signal', onSignal);
        hangUp();
    };
}
