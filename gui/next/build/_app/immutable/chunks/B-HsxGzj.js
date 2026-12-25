import{n,r}from"./BNu7D3bT.js";import{t}from"./B_bKnyWZ.js";var e={get:async(n={},t)=>{let e=n.attribute===`id`?`id`:`email`,i=parseInt(n.page)>0?parseInt(n.page):1,a=n.value?JSON.stringify(String(n.value)):``,o=``,s=``;a&&(o+=e===`email`?`email: { contains: ${a} }`:`id: { value: ${a} }`,e===`id`&&(s=`
          deleted_at
          created_at
          external_id
          jwt_token
          temporary_token
          name
          first_name
          middle_name
          last_name
          slug
          language
        `));let c=`
      query {
        users(
          page: ${i}
          per_page: 50
          sort: { id: { order: DESC } }
          filter: {
            ${o}
          }
        ) {
          current_page
          total_pages
          results {
            id
            email
            ${s}
            properties
          }
        }
      }`;return r({query:c},t).then(n=>n.users)},delete:async r=>{let t=`
      mutation {
        user_delete(id: ${JSON.stringify(String(r))}){ id }
      }
    `;return n({query:t},!1)},create:async(r,e,i)=>{let a=t(i),o=`
      mutation${a.variablesDefinition} {
        user: user_create(user: { email: ${JSON.stringify(String(r))}, password: ${JSON.stringify(String(e))}, properties: [${a.properties}] }) {
          id
        }
      }
    `;return n({query:o,variables:a.variables},!1)},edit:async(r,e,i)=>{let a=t(i),o=`
      mutation${a.variablesDefinition} {
        user_update(user: { email: ${JSON.stringify(String(e))}, properties: [${a.properties}] }, id: ${JSON.stringify(String(r))}) {
          id
        }
      }
    `;return n({query:o,variables:a.variables},!1)},getCustomProperties:async()=>r({query:`
      query {
        admin_user_schema {
          properties {
            attribute_type
            name
          }
        }
      }
    `},!1).then(n=>n.admin_user_schema.properties)};export{e as t};