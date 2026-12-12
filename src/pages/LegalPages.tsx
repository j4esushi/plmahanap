import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api/client.ts';
import { PublicNavbar } from '../components/PortalNavbar.tsx';
import { LegalLinks } from '../components/LegalLinks.tsx';
import { useRouter } from '../context/RouterContext.tsx';

const EFFECTIVE_DATE = 'December 13, 2026';

function useContactEmail(): string | null {
  const [email, setEmail] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    apiFetch<{ privacyContactEmail: string | null }>('/api/site-info')
      .then((res) => {
        if (active) setEmail(res.privacyContactEmail);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  return email;
}

function ContactLine() {
  const email = useContactEmail();
  return email ? (
    <>
      email <a href={`mailto:${email}`} className="text-primary underline break-all">{email}</a>
    </>
  ) : (
    <>reply to any email PLMahanap has sent you (for example, your verification code email)</>
  );
}

function LegalLayout({ title, children }: { title: string; children: React.ReactNode }) {
  const { navigate } = useRouter();
  return (
    <div className="min-h-screen flex flex-col bg-background text-on-background">
      <PublicNavbar />
      <main className="flex-1 w-full max-w-3xl mx-auto px-4 sm:px-6 py-10">
        <article className="bg-surface rounded-xl border border-outline-variant p-6 sm:p-10 space-y-6 legal-prose">
          <header className="space-y-2">
            <h1 className="font-headline text-headline-md text-on-surface">{title}</h1>
            <p className="font-body text-body-sm text-on-surface-muted">Effective {EFFECTIVE_DATE}</p>
          </header>
          {children}
        </article>
        <p className="mt-6 text-center font-body text-body-sm text-on-surface-muted">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              navigate('/');
            }}
            className="text-primary hover:underline"
          >
            ← Back to PLMahanap
          </a>
        </p>
      </main>
      <footer className="bg-primary text-on-primary">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-5 flex flex-col sm:flex-row items-center justify-between gap-2 text-body-sm">
          <span className="opacity-85">PLMahanap · Independent student-built platform · Not officially affiliated with PLM.</span>
          <LegalLinks className="text-accent" />
        </div>
      </footer>
    </div>
  );
}

function Section({ heading, children }: { heading: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="font-title text-title-lg text-on-surface">{heading}</h2>
      <div className="font-body text-body-md text-on-surface-muted space-y-2">{children}</div>
    </section>
  );
}

export function PrivacyPolicyPage() {
  const { navigate } = useRouter();
  return (
    <LegalLayout title="Privacy Policy">
      <p className="font-body text-body-md text-on-surface-muted">
        PLMahanap is an independent, student-built lost and found website for the Pamantasan ng Lungsod ng Maynila (PLM)
        community. It is <strong className="text-on-surface">not run by PLM</strong>. This policy explains what personal
        information we collect, why, how long we keep it, and your rights under the Philippine Data Privacy Act of 2012
        (Republic Act No. 10173).
      </p>

      <Section heading="1. Who is responsible">
        <p>
          The PLMahanap student team is the personal information controller for this website. For any privacy question or
          request, <ContactLine />.
        </p>
      </Section>

      <Section heading="2. What we collect">
        <ul className="list-disc pl-5 space-y-1">
          <li>
            <strong className="text-on-surface">Account details:</strong> full name, public nickname, @plm.edu.ph email
            address, college, profile photo (optional), and your password, which we store only as a one-way hash.
          </li>
          <li>
            <strong className="text-on-surface">Reports you post:</strong> item title, category, description, building and
            map pin, date and time, custody details, photos, and for found IDs the printed name (shown masked to others).
          </li>
          <li>
            <strong className="text-on-surface">Claims and chats:</strong> answers to security questions, proof photos,
            the checklist you confirm, messages you exchange, and handover records.
          </li>
          <li>
            <strong className="text-on-surface">Feedback you send:</strong> the type, subject and message from the
            homepage feedback form, plus the name and email if you choose to give them, the page you sent it from, and
            your browser type. If you are signed in, it is linked to your account.
          </li>
          <li>
            <strong className="text-on-surface">Technical data:</strong> a sign-in cookie, your IP address (used briefly
            to limit abuse such as password guessing), and server logs kept by our hosting provider.
          </li>
        </ul>
        <p>
          We do <strong className="text-on-surface">not</strong> collect student numbers, and we do not use advertising
          or tracking cookies.
        </p>
      </Section>

      <Section heading="3. Why we use it">
        <ul className="list-disc pl-5 space-y-1">
          <li>To verify that you are a PLM student and keep your account secure.</li>
          <li>To show lost and found reports and help owners and finders reach each other.</li>
          <li>To check ownership claims and confirm handovers with a one-time PIN.</li>
          <li>To send you notifications and, if you choose, emails about claims, messages and possible matches.</li>
          <li>To let moderators review reported listings or chats and prevent fraud or misuse.</li>
        </ul>
        <p>We process your information based on your consent when you create an account, and to provide the service you asked for.</p>
      </Section>

      <Section heading="4. What other people can see">
        <p>
          Other students see your nickname, college and verified badge, plus the reports you post. Your full name and
          email are visible only to you and to platform moderators. Photos of IDs and cards are blurred for the public.
          Chat messages are visible only to the two people in the chat, and to moderators if a chat is reported.
        </p>
      </Section>

      <Section heading="5. Who processes data for us">
        <p>We do not sell or rent your information. We use these service providers to run the website:</p>
        <ul className="list-disc pl-5 space-y-1">
          <li>Supabase: database and photo storage (servers in Singapore).</li>
          <li>Vercel: website hosting.</li>
          <li>Google (Gmail): sending verification codes and alert emails.</li>
        </ul>
        <p>We may disclose information if required by law or a lawful order.</p>
      </Section>

      <Section heading="6. How long we keep it">
        <ul className="list-disc pl-5 space-y-1">
          <li>Photos of items marked Returned are permanently deleted 7 days later.</li>
          <li>Open reports are hidden automatically 45 days after they are posted.</li>
          <li>Verification codes expire after 10 minutes.</li>
          <li>Your account and everything linked to it is kept until you delete your account.</li>
          <li>
            Basic activity records (for example, “a listing was archived”) are kept without your name after deletion so
            moderators can investigate past abuse.
          </li>
          <li>Feedback is kept for one year and then deleted, or sooner if you delete your account.</li>
          <li>Database backups are kept for up to 30 days and then deleted.</li>
        </ul>
      </Section>

      <Section heading="7. Your rights">
        <p>
          You have the right to be informed, to access, to correct, to object, to data portability, to have your data
          erased, and to file a complaint with the National Privacy Commission (privacy.gov.ph).
        </p>
        <ul className="list-disc pl-5 space-y-1">
          <li>
            Correct your details or change email alerts any time in your{' '}
            <a
              href="/profile"
              onClick={(e) => {
                e.preventDefault();
                navigate('/profile');
              }}
              className="text-primary underline"
            >
              Profile
            </a>
            .
          </li>
          <li>Withdraw any of your posts from My Reports.</li>
          <li>Delete your whole account from the bottom of your Profile page. This cannot be undone.</li>
          <li>
            For a copy of your data or any other request, <ContactLine />. We aim to reply within 15 days.
          </li>
        </ul>
      </Section>

      <Section heading="8. Security">
        <p>
          Connections are encrypted (HTTPS), passwords are hashed, photos are stored privately and served only through
          our access checks, and database access is restricted. No system is perfectly secure; if a breach affects you,
          we will notify you and the National Privacy Commission as the law requires.
        </p>
      </Section>

      <Section heading="9. Changes">
        <p>
          If we change this policy we will update the date above. For important changes we will also notify you on the
          website.
        </p>
      </Section>
    </LegalLayout>
  );
}

export function TermsPage() {
  return (
    <LegalLayout title="Terms of Use">
      <p className="font-body text-body-md text-on-surface-muted">
        By creating an account or using PLMahanap you agree to these terms. PLMahanap is an independent student-built
        project and is <strong className="text-on-surface">not an official service of Pamantasan ng Lungsod ng Maynila</strong>.
      </p>

      <Section heading="1. Who can use PLMahanap">
        <p>
          Anyone can browse public listings. To post, claim or chat you need a verified @plm.edu.ph email address. Keep
          your password private; you are responsible for activity on your account.
        </p>
      </Section>

      <Section heading="2. Be honest">
        <ul className="list-disc pl-5 space-y-1">
          <li>Only report items you really lost or found, and describe them accurately.</li>
          <li>Only claim items that are yours. False claims are taken seriously and may be reported to the university.</li>
          <li>Do not post other people's personal information beyond what is needed to return an item.</li>
        </ul>
      </Section>

      <Section heading="3. Not allowed">
        <ul className="list-disc pl-5 space-y-1">
          <li>Harassment, threats, hate speech, or sexual content.</li>
          <li>Selling, advertising, scams, or asking for payment or rewards to return an item.</li>
          <li>Spam, fake accounts, or trying to break or overload the website.</li>
        </ul>
      </Section>

      <Section heading="4. Meetups and handovers">
        <p>
          Meet in public places on campus during school hours, or use the Lost &amp; Found Desk. Only give your Handover
          PIN to the person returning your item, at the moment you receive it. PLMahanap does not hold, inspect, or
          guarantee any item, and is not responsible for what happens at a meetup.
        </p>
      </Section>

      <Section heading="5. Moderation">
        <p>
          Moderators may archive listings, close claims, and suspend accounts that break these terms or put others at
          risk. If you think a decision was a mistake, contact a moderator.
        </p>
      </Section>

      <Section heading="6. Your content">
        <p>
          You keep ownership of the photos and text you post. You allow PLMahanap to store and display them for the
          purpose of returning lost items. You can withdraw a post or delete your account at any time.
        </p>
      </Section>

      <Section heading="7. No guarantees">
        <p>
          PLMahanap is provided as-is, free of charge, by students. We do our best to keep it running and accurate, but
          we cannot promise that every item will be found or that the website will always be available. To the extent
          allowed by law, we are not liable for lost, damaged, or wrongly claimed items.
        </p>
      </Section>

      <Section heading="8. Privacy">
        <p>How we handle your personal information is explained in our Privacy Policy.</p>
      </Section>

      <Section heading="9. Changes">
        <p>We may update these terms. Continuing to use PLMahanap after a change means you accept the new terms.</p>
      </Section>
    </LegalLayout>
  );
}
