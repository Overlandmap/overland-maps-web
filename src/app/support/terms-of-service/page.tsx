'use client'

import Link from 'next/link'
import { useLanguage } from '../../../contexts/LanguageContext'
import NavigationBar from '../../../components/NavigationBar'

const translations = {
  en: { back_to_support: 'Back to Support', title: 'Terms of Service' },
  de: { back_to_support: 'Zurück zum Support', title: 'Nutzungsbedingungen' },
  es: { back_to_support: 'Volver a Soporte', title: 'Términos del Servicio' },
  fr: { back_to_support: 'Retour au Support', title: 'Conditions Générales d’Utilisation' },
  it: { back_to_support: 'Torna al Supporto', title: 'Termini di servizio' },
  nl: { back_to_support: 'Terug naar Ondersteuning', title: 'Servicevoorwaarden' },
  ru: { back_to_support: 'Назад в Поддержку', title: 'Условия использования' }
}

function TermsOfServicePageContent() {
  const { language } = useLanguage()
  const t = translations[language as keyof typeof translations] || translations.en

  return (
    <div className="min-h-screen bg-gray-50">
      <NavigationBar currentSection="support" />

      <main className="px-4 sm:px-6 lg:px-8 py-20">
        <article className="max-w-4xl mx-auto">
          <Link href="/support" className="text-blue-600 hover:text-blue-700 mb-4 inline-flex items-center">
            <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
            {t.back_to_support}
          </Link>

          <h1 className="text-4xl font-bold text-gray-900 mb-8 mt-4">
            {t.title} - Overland Map
          </h1>

          <div className="bg-white rounded-lg shadow-sm p-8 space-y-8 text-gray-700 leading-relaxed">
            {language === 'fr' ? (
              <>
                <section className="space-y-3">
                  <h2 className="text-2xl font-semibold text-gray-900">1. Champ d&apos;Application et Acceptation</h2>
                  <p>
                    Conformément aux articles 1 et suivants du Code des obligations suisse (CO), les présentes Conditions Générales d&apos;Utilisation (&quot;CGU&quot;) régissent l&apos;utilisation de l&apos;application Overland Map (ci-après &quot;le Service&quot;). En utilisant le Service, vous acceptez expressément ces CGU. Si vous n&apos;acceptez pas ces CGU, veuillez renoncer à l&apos;utilisation du Service.
                  </p>
                </section>

                <section className="space-y-3">
                  <h2 className="text-2xl font-semibold text-gray-900">2. Description du Service et Utilisation du Contenu</h2>
                  <p>
                    Les traces, parcours et itinéraires (ci-après &quot;le Contenu&quot;) sont mis à disposition conformément à l&apos;article 363 CO. En téléchargeant le Contenu, vous reconnaissez et acceptez que :
                  </p>
                  <ol className="list-[lower-alpha] list-inside space-y-2 pl-4">
                    <li>Le Contenu est fourni &quot;en l&apos;état&quot;, sans garantie d&apos;exactitude ou d&apos;adéquation à un usage particulier</li>
                    <li>Les conditions météorologiques, modifications du terrain et autres facteurs peuvent affecter la fiabilité du Contenu</li>
                    <li>Vous assumez l&apos;entière responsabilité de l&apos;utilisation du Contenu</li>
                    <li>Votre jugement personnel, vos compétences et votre expérience sont déterminants pour l&apos;utilisation des traces</li>
                  </ol>
                </section>

                <section className="space-y-3">
                  <h2 className="text-2xl font-semibold text-gray-900">3. Exclusion de Responsabilité</h2>
                  <p>Conformément aux articles 97 et suivants du CO, nous excluons, dans les limites légales, toute responsabilité pour :</p>
                  <ul className="list-disc list-inside space-y-2 pl-4">
                    <li>Les dommages corporels, décès ou dommages matériels liés à l&apos;utilisation du Contenu</li>
                    <li>Les pertes ou dommages résultant de l&apos;utilisation du Contenu</li>
                    <li>Les inexactitudes ou erreurs dans le Contenu</li>
                    <li>Les modifications des parcours ou du terrain</li>
                    <li>L&apos;inadéquation de votre préparation ou équipement</li>
                    <li>Les risques inhérents aux activités de plein air</li>
                  </ul>
                  <p>
                    Cette exclusion de responsabilité s&apos;applique dans les limites de l&apos;article 100 CO, excluant uniquement la responsabilité pour faute légère.
                  </p>
                </section>

                <section className="space-y-3">
                  <h2 className="text-2xl font-semibold text-gray-900">4. Obligations de l&apos;Utilisateur</h2>
                  <p>En vertu des articles 2 et 3 du Code civil suisse (CC), vous vous engagez à :</p>
                  <ul className="list-disc list-inside space-y-2 pl-4">
                    <li>Vous préparer adéquatement pour les activités de plein air</li>
                    <li>Obtenir les autorisations nécessaires</li>
                    <li>Respecter la législation suisse et les réglementations cantonales</li>
                    <li>Respecter la propriété privée (art. 641 CC)</li>
                    <li>Utiliser l&apos;équipement de sécurité approprié</li>
                    <li>Vérifier les conditions avant toute activité</li>
                  </ul>
                </section>

                <section className="space-y-3">
                  <h2 className="text-2xl font-semibold text-gray-900">5. Indemnisation</h2>
                  <p>
                    Conformément à l&apos;article 41 CO, vous acceptez d&apos;indemniser notre société pour tout dommage causé par une utilisation inappropriée du Service ou du Contenu.
                  </p>
                </section>

                <section className="space-y-3">
                  <h2 className="text-2xl font-semibold text-gray-900">6. Absence de Conseil Professionnel</h2>
                  <p>
                    Le Service ne constitue pas une prestation de guide de montagne au sens de la Loi fédérale sur les guides de montagne et les organisateurs d&apos;autres activités à risque. Nous recommandons :
                  </p>
                  <ul className="list-disc list-inside space-y-2 pl-4">
                    <li>De consulter des professionnels qualifiés</li>
                    <li>De suivre une formation adaptée</li>
                    <li>D&apos;utiliser plusieurs sources de navigation</li>
                    <li>De consulter les bulletins officiels (MétéoSuisse, SLF)</li>
                  </ul>
                </section>

                <section className="space-y-3">
                  <h2 className="text-2xl font-semibold text-gray-900">7. Protection des Données</h2>
                  <p>Conformément à la Loi fédérale sur la protection des données (LPD) :</p>
                  <ul className="list-disc list-inside space-y-2 pl-4">
                    <li>Nous traitons vos données conformément au droit suisse</li>
                    <li>Vous disposez d&apos;un droit d&apos;accès et de rectification</li>
                    <li>Les données sont stockées sur des serveurs en Suisse</li>
                    <li>Pour exercer vos droits : [adresse email]</li>
                  </ul>
                </section>

                <section className="space-y-3">
                  <h2 className="text-2xl font-semibold text-gray-900">8. Modification des CGU</h2>
                  <p>
                    Conformément à l&apos;article 12 CO, nous nous réservons le droit de modifier ces CGU. Les modifications seront communiquées de manière appropriée.
                  </p>
                </section>

                <section className="space-y-3">
                  <h2 className="text-2xl font-semibold text-gray-900">9. For et Droit Applicable</h2>
                  <p>
                    Les présentes CGU sont soumises au droit suisse, à l&apos;exclusion des règles de conflit de lois. Le for juridique est Neuchâtel, Suisse, sous réserve de fors impératifs.
                  </p>
                </section>

                <section className="space-y-3">
                  <h2 className="text-2xl font-semibold text-gray-900">10. Règlement des Litiges</h2>
                  <p>En cas de litige :</p>
                  <ol className="list-decimal list-inside space-y-2 pl-4">
                    <li>Les parties tentent d&apos;abord un règlement amiable</li>
                    <li>En cas d&apos;échec, les tribunaux ordinaires sont compétents</li>
                    <li>Pour les consommateurs, le for est celui de leur domicile (art. 32 CPC)</li>
                  </ol>
                </section>

                <section className="space-y-3">
                  <h2 className="text-2xl font-semibold text-gray-900">11. Nullité Partielle</h2>
                  <p>
                    Si certaines dispositions des CGU devaient être nulles ou inefficaces, la validité des autres dispositions n&apos;en serait pas affectée (art. 20 CO).
                  </p>
                </section>

                <p className="border-t border-gray-200 pt-6 text-sm text-gray-500">
                  Dernière mise à jour : 25 octobre 2024
                </p>
              </>
            ) : (
              <>
            <section className="space-y-3">
              <h2 className="text-2xl font-semibold text-gray-900">1. Acceptance of Terms</h2>
              <p>
                By accessing and using the Overland Map application (&quot;the Service&quot;), you agree to be bound by these Terms of Service (&quot;Terms&quot;). If you do not agree to these Terms, please do not use the Service.
              </p>
            </section>

            <section className="space-y-3">
              <h2 className="text-2xl font-semibold text-gray-900">2. Use of Downloaded Content</h2>
              <p>
                The tracks, routes, and itineraries (&quot;Content&quot;) provided through our Service are for informational purposes only. By downloading any Content, you acknowledge and agree that:
              </p>
              <ol className="list-[lower-alpha] list-inside space-y-2 pl-4">
                <li>The accuracy, reliability, and suitability of the Content for any purpose is not guaranteed</li>
                <li>Weather conditions, terrain changes, and other factors may affect the accuracy and usability of the Content</li>
                <li>You are solely responsible for how you use the downloaded Content</li>
                <li>You must rely on your own judgment, skills, and experience when following any tracks or routes</li>
              </ol>
            </section>

            <section className="space-y-3">
              <h2 className="text-2xl font-semibold text-gray-900">3. Disclaimer of Liability</h2>
              <p>We expressly disclaim all liability for:</p>
              <ul className="list-disc list-inside space-y-2 pl-4">
                <li>Any personal injury, death, or property damage resulting from the use of downloaded Content</li>
                <li>Loss or damage arising from the interpretation or use of the Content</li>
                <li>Inaccuracies or errors in the Content</li>
                <li>Changes in routes, terrain, or accessibility</li>
                <li>Your preparation, equipment, or ability to navigate the routes</li>
                <li>Natural hazards, weather conditions, or any other risks associated with outdoor activities</li>
              </ul>
            </section>

            <section className="space-y-3">
              <h2 className="text-2xl font-semibold text-gray-900">4. User Responsibilities</h2>
              <p>You agree that:</p>
              <ul className="list-disc list-inside space-y-2 pl-4">
                <li>You will properly prepare for any outdoor activities</li>
                <li>You will obtain necessary permits and authorizations</li>
                <li>You will follow local laws and regulations</li>
                <li>You will respect private property and protected areas</li>
                <li>You will carry appropriate safety and navigation equipment</li>
                <li>You will check current conditions before undertaking any activity</li>
              </ul>
            </section>

            <section className="space-y-3">
              <h2 className="text-2xl font-semibold text-gray-900">5. Indemnification</h2>
              <p>
                You agree to indemnify and hold harmless our company, its officers, employees, and agents from any claims, losses, damages, liabilities, costs, and expenses arising from your use of the downloaded Content.
              </p>
            </section>

            <section className="space-y-3">
              <h2 className="text-2xl font-semibold text-gray-900">6. No Professional Advice</h2>
              <p>The Content provided is not a substitute for professional guidance. We strongly recommend:</p>
              <ul className="list-disc list-inside space-y-2 pl-4">
                <li>Consulting with qualified guides or instructors</li>
                <li>Obtaining proper training for outdoor activities</li>
                <li>Using multiple navigation sources</li>
                <li>Checking official sources for current conditions and restrictions</li>
              </ul>
            </section>

            <section className="space-y-3">
              <h2 className="text-2xl font-semibold text-gray-900">7. Modification of Terms</h2>
              <p>
                We reserve the right to modify these Terms at any time. Continued use of the Service after any modifications indicates acceptance of the updated Terms.
              </p>
            </section>

            <section className="space-y-3">
              <h2 className="text-2xl font-semibold text-gray-900">8. Governing Law</h2>
              <p>
                These Terms shall be governed by and construed in accordance with applicable laws, without regard to conflicts of law principles.
              </p>
            </section>

            <p className="border-t border-gray-200 pt-6 text-sm text-gray-500">
              Last Updated: October 25th, 2024
            </p>
              </>
            )}
          </div>
        </article>
      </main>
    </div>
  )
}

export default function TermsOfServicePage() {
  return <TermsOfServicePageContent />
}
