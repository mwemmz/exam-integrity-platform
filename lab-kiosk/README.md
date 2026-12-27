# Exam-room kit (locked lab setup)

For high-stakes exams, run the exam in a room on managed computers. The platform's own checks (camera, voice,
window guard, second-screen and session alerts) then sit on top of a computer the student cannot tamper with.

## What you set up, in order

1. **Server side (in the instructor's exam form, "Exam-room mode")**
   - Enter the room's public network address(es), e.g. `41.63.10.20` or `196.1.2.0/24`. The exam can then only be
     started or resumed from that network. Find the address by opening any "what is my IP" page from a lab computer.
   - Tick "Students need a code". The invigilator reads the 6-character code out when the exam begins.
2. **Each lab computer, once**
   - Edit the addresses in `chrome-policies.json` if your exam site is on a different address.
   - Run `install-policies.ps1` as Administrator. It blocks developer tools, extensions, private windows, printing,
     downloads and every website except the exam site, in both Chrome and Edge. Check `chrome://policy`.
   - Put `start-exam.bat` on the desktop. It opens the exam full screen in a fresh profile each time.
3. **Windows itself**
   - Use a student account that is not an administrator. Turn off USB storage if you can.
   - For the strongest lock, use Windows **Assigned Access** (single-app kiosk) with the browser, or Group Policy to
     disable Task Manager, Win+R and Alt+Tab for the exam account.
4. **Room network**
   - Block AI and chat sites and remote-control tools at the router, and allow only the exam site (plus Google's
     public STUN address `stun.l.google.com` if you use the invigilator live view).
   - Keep the computers patched, with the browser auto-updating.
5. **Before exam day:** do one full practice sitting on every computer: sign in, camera and microphone allowed, code,
   submit. Check that the live wall shows each student and that "Watch live" connects.

## What this stops, and what it does not

Stops: other websites and AI chat tools in the browser, developer tools, extensions that read the page, printing,
downloads, private windows, starting the exam from home, and sharing the exam link with someone outside the room.

Does not stop: a phone on the desk, a person leaning over, or someone with physical access to the computer's
keyboard shortcuts if the computer itself is not locked down (hence step 3). The invigilator, the camera checks and
the live view cover those.

Always test the policy file on one computer before rolling it out. A rule that is too strict can block the exam
site's own camera or connection.
